/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * LinkedIn. TWO separate things with very different access rules:
 *
 *  1. SHARING works now. Magnet builds a share kit (text, tracked link, per-job apply address, QR) and a recruiter posts it with LinkedIn's
 *     own share dialog, or Magnet posts through the API when the connector has a token with the sharing permission.
 *  2. COMMENT CAPTURE needs access that LinkedIn grants per app (Community Management API, r_organization_social, and the person must be a
 *     page admin). It stays OFF until the connector setting is on AND LinkedIn's grant includes the scope ("Waiting for LinkedIn access"
 *     until then). Comments on a personal profile post cannot be read by API at all: use paste capture. Magnet never scrapes LinkedIn.
 *
 * Endpoint paths and the LinkedIn-Version header follow LinkedIn's public Posts and Social Actions docs and are NOT verified against a live
 * approved app. Fixtures: tests/capture/fixtures/linkedin-*.json.
 */
import type { Actor } from "../ats/ctx";
import { E, audit, need } from "../ats/ctx";
import { buildContext } from "../connectors/instance";
import { createLink } from "../careers/links";
import { loadJob } from "../ats/jobs";
import type { Db } from "../db/client";
import type { ConnectorContext } from "../connectors/types";
import { connectors } from "../db/schema";
import { and, eq } from "drizzle-orm";
import { PermanentError, asString, sha } from "./common";
import { createDraft } from "./drafts";
import { channelGate } from "./gate";
import { recordEvent, type EventRow } from "./ledger";
import { dispatchEvent, processEvent, type HandlerResult } from "./process";
import { getConfig } from "./settings";
import { submitCaptured } from "./submit";
import { nameFromEmail, usableName } from "./mailbox/parse";
import { findOrCreateLink } from "../careers/links";
import { siteConfig } from "../careers/site";
import { jobSlug } from "@/lib/careers";
import { jobs } from "../db/schema";

export const LI_VERSION = "202405";
const LI_BASE = "https://api.linkedin.com/rest";
const COMMENT_SCOPE = "r_organization_social";
const ORG_POST_SCOPE = "w_organization_social";
const MEMBER_POST_SCOPE = "w_member_social";

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;

// ---- access status (what the Control Center shows) ------------------------------------------------------------------------------------

export interface LinkedinStatus {
  connector_enabled: boolean;
  has_token: boolean;
  scopes: { scope: string; granted: boolean; needs_approval: boolean; feature: string }[];
  sharing: { available: boolean; as: "organization" | "member" | null; note: string };
  comment_capture: { flag_on: boolean; scope_granted: boolean; active: boolean; note: string };
}

export async function linkedinStatus(db: Db, workspaceId: string): Promise<LinkedinStatus> {
  const ctx = await buildContext(db, workspaceId, "linkedin");
  const [row] = await db
    .select({ enabled: connectors.enabled })
    .from(connectors)
    .where(and(eq(connectors.workspaceId, workspaceId), eq(connectors.type, "linkedin")));
  const granted = new Set(ctx.scopesGranted);
  const hasToken = !!ctx.credentials.access_token;
  const flag = ctx.config.commentCapture === "on";
  const scopeOk = granted.has(COMMENT_SCOPE);
  const org = granted.has(ORG_POST_SCOPE);
  const member = granted.has(MEMBER_POST_SCOPE);
  return {
    connector_enabled: !!row?.enabled,
    has_token: hasToken,
    scopes: [
      {
        scope: MEMBER_POST_SCOPE,
        granted: member,
        needs_approval: false,
        feature: "Post as a person",
      },
      {
        scope: ORG_POST_SCOPE,
        granted: org,
        needs_approval: true,
        feature: "Post to the company page",
      },
      {
        scope: COMMENT_SCOPE,
        granted: scopeOk,
        needs_approval: true,
        feature: "Read comments on page posts",
      },
      {
        scope: "r_ads_leadgen_automation",
        granted: granted.has("r_ads_leadgen_automation"),
        needs_approval: true,
        feature: "Lead Gen Forms",
      },
    ],
    sharing: {
      available: !!row?.enabled && hasToken && (org || member),
      as: org ? "organization" : member ? "member" : null,
      note:
        org || member
          ? "Magnet can post for you."
          : "Use the share kit and LinkedIn's share window. No access needed.",
    },
    comment_capture: {
      flag_on: flag,
      scope_granted: scopeOk,
      active: !!row?.enabled && hasToken && flag && scopeOk,
      note: !scopeOk
        ? "Waiting for LinkedIn access (r_organization_social). Comments on personal posts can only be captured by paste."
        : !flag
          ? "Granted by LinkedIn. Switch on comment capture in the connector settings."
          : "On: page post comments are read every 10 minutes.",
    },
  };
}

// ---- share kit ----------------------------------------------------------------------------------------------------------------------

export interface ShareKit {
  job: { id: string; code: string; title: string };
  link: { url: string; apply_email: string; qr_svg?: string; campaign: string | null };
  text: { short: string; long: string; hashtags: string[] };
  share_window_url: string;
  api: { can_post: boolean; as: "organization" | "member" | null };
}

const hashtagOf = (s: string) => `#${s.replace(/[^\p{L}\p{N}]+/gu, "").slice(0, 30)}`;

/** A ready to post kit for one job. Nothing is posted. */
export async function shareKit(
  actor: Actor,
  jobId: string,
  campaign?: string | null,
): Promise<ShareKit> {
  need(actor, "careers.manage");
  const job = await loadJob(actor, jobId);
  if (job.status !== "open") throw E.invalid("Only an open job can be shared");
  const link = (await createLink(actor, jobId, {
    channel: "linkedin",
    ...(campaign ? { campaign } : {}),
  })) as any;
  const site = await siteConfig(actor.db, actor.workspaceId);
  const where =
    Array.isArray(job.locations) && job.locations.length
      ? String(job.locations[0])
      : job.locationType === "remote"
        ? "Remote"
        : "";
  const tags = [hashtagOf(site.companyName), "#hiring", job.team ? hashtagOf(job.team) : ""].filter(
    Boolean,
  );
  const first = `${site.companyName} is hiring: ${job.title}${where ? ` (${where})` : ""}.`;
  const short = `${first} Apply here: ${link.url}`;
  const long = `${first}\n\n${String(job.description || "")
    .replace(/\s+/g, " ")
    .slice(0, 400)
    .trim()}${job.description ? "..." : ""}\n\nApply here: ${link.url}\nOr email ${link.apply_email}\n\n${tags.join(" ")}`.replace(
    /\n{3,}/g,
    "\n\n",
  );
  const st = await linkedinStatus(actor.db, actor.workspaceId);
  return {
    job: { id: job.id, code: job.code, title: job.title },
    link: {
      url: link.url,
      apply_email: link.apply_email,
      qr_svg: link.qr_svg,
      campaign: campaign ?? null,
    },
    text: { short, long, hashtags: tags },
    share_window_url: `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(link.url)}`,
    api: { can_post: st.sharing.available, as: st.sharing.as },
  };
}

/** Post the kit through the connector. dry_run (default in MCP) shows the exact request body without sending. */
export async function sharePost(
  actor: Actor,
  jobId: string,
  input: { text?: string; as?: "organization" | "member"; campaign?: string | null },
  dryRun: boolean,
) {
  need(actor, "careers.manage");
  need(actor, "integrations.manage");
  const kit = await shareKit(actor, jobId, input.campaign);
  const text = input.text?.trim() || kit.text.long;
  const { runConnectorAction } = await import("../connectors/actions");
  const out = await runConnectorAction(
    actor.db,
    actor.workspaceId,
    "linkedin",
    "share_post",
    { text, as: input.as },
    { dryRun, userId: actor.userId, label: actor.label },
  );
  if (!dryRun)
    await audit(actor, "capture.linkedin_shared", "job", jobId, undefined, {
      as: input.as ?? kit.api.as,
    });
  return { kit_link: kit.link.url, ...(out as object) };
}

// ---- API adapters (used by the connector actions) ---------------------------------------------------------------------------------------

const liHeaders = (ctx: ConnectorContext) => ({
  authorization: `Bearer ${ctx.credentials.access_token}`,
  "linkedin-version": LI_VERSION,
  "x-restli-protocol-version": "2.0.0",
});

export async function postToLinkedin(
  ctx: ConnectorContext,
  input: { text: string; as?: "organization" | "member" },
  dryRun: boolean,
) {
  const org = ctx.scopesGranted.includes(ORG_POST_SCOPE);
  const as = input.as ?? (org ? "organization" : "member");
  const orgId = asString(ctx.config.organizationId);
  if (as === "organization" && !orgId)
    throw new Error("Set the company page id in the LinkedIn connector settings");
  if (as === "organization" && !org)
    throw new Error(
      "Posting to the company page needs w_organization_social, which LinkedIn must approve",
    );
  if (as === "member" && !ctx.scopesGranted.includes(MEMBER_POST_SCOPE))
    throw new Error("Posting as a person needs w_member_social. Connect LinkedIn again.");
  const author =
    as === "organization"
      ? `urn:li:organization:${orgId}`
      : `urn:li:person:${asString(ctx.config.memberId) ?? "me"}`;
  const body = {
    author,
    commentary: input.text.slice(0, 3000),
    visibility: "PUBLIC",
    distribution: {
      feedDistribution: "MAIN_FEED",
      targetEntities: [],
      thirdPartyDistributionChannels: [],
    },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
  };
  if (dryRun) return { dry_run: true, would: `post to LinkedIn as ${as}`, request: body };
  const res = await ctx.fetch(
    `${LI_BASE}/posts`,
    {
      method: "POST",
      headers: { ...liHeaders(ctx), "content-type": "application/json" },
      body: JSON.stringify(body),
    },
    { action: "share_post", mask: [ctx.credentials.access_token ?? ""] },
  );
  if (res.status >= 400) throw new Error(`LinkedIn refused the post (HTTP ${res.status})`);
  return { dry_run: false, posted: true, post_id: res.headers.get("x-restli-id") ?? null };
}

export interface LiComment {
  id: string;
  text: string;
  author?: string;
  at?: Date;
}

export async function fetchPostComments(
  ctx: ConnectorContext,
  postUrn: string,
): Promise<LiComment[]> {
  const res = await ctx.fetch(
    `${LI_BASE}/socialActions/${encodeURIComponent(postUrn)}/comments?count=100`,
    { headers: liHeaders(ctx) },
    { action: "read_comments", mask: [ctx.credentials.access_token ?? ""] },
  );
  if (res.status === 403 || res.status === 401)
    throw new Error(
      `LinkedIn has not granted comment access to this app (HTTP ${res.status}). Waiting for LinkedIn access.`,
    );
  if (res.status >= 400)
    throw new Error(`LinkedIn answered HTTP ${res.status} when reading comments`);
  const b = (await res.json()) as any;
  return (b.elements ?? []).map((c: any) => ({
    id: String(c.id ?? c["$URN"] ?? sha(JSON.stringify(c))),
    text: String(c.message?.text ?? ""),
    author: asString(c.actor),
    at: c.created?.time ? new Date(c.created.time) : undefined,
  }));
}

// ---- capture ----------------------------------------------------------------------------------------------------------------------------------

export interface CommentIn {
  id: string;
  text: string;
  author?: string;
  at?: Date;
}

/** Keep comments that contain an email address, write them to the ledger, process them. Comments without an address are only counted. */
export async function captureLinkedinComments(
  db: Db,
  workspaceId: string,
  comments: CommentIn[],
  opts: {
    jobId: string | null;
    via: "api" | "paste";
    postUrn?: string;
    submittedBy?: string | null;
    applyLink?: string;
  },
) {
  // the paste door needs only the channel's own switch; the poll door has checked the connector as well
  if (!(await channelGate(db, workspaceId, "linkedin", [])).open)
    throw E.conflict("LinkedIn capture is switched off in Capture settings.");
  let skipped = 0;
  let recorded = 0;
  const eventIds: string[] = [];
  for (const c of comments) {
    const email = EMAIL.exec(c.text.slice(0, 2000))?.[0]?.toLowerCase();
    if (!email) {
      skipped++;
      continue;
    }
    const rec = await recordEvent(db, {
      workspaceId,
      channel: "linkedin",
      kind: "comment",
      externalId: `li:${opts.postUrn ?? "paste"}:${c.id}`,
      occurredAt: c.at ?? null,
      jobId: opts.jobId,
      payload: {
        comment_id: c.id,
        text: c.text.slice(0, 1000),
        author: c.author ?? null,
        email,
        post: opts.postUrn ?? null,
        job_id: opts.jobId,
        via: opts.via,
        submitted_by: opts.submittedBy ?? null,
        apply_link: opts.applyLink ?? null,
      },
    });
    eventIds.push(rec.id);
    if (!rec.fresh) continue;
    recorded++;
    if (opts.via === "paste") await processEvent(db, rec.id);
    else await dispatchEvent(db, rec.id);
  }
  return { recorded, skipped, eventIds };
}

/** Every 10 minutes: read comments of the tracked page posts. Does nothing until LinkedIn's grant includes the scope and the flag is on. */
export async function pollLinkedinComments(db: Db, workspaceId: string) {
  if (!(await channelGate(db, workspaceId, "linkedin")).open)
    return { active: false, reason: "LinkedIn capture is switched off", posts: 0, recorded: 0 };
  const st = await linkedinStatus(db, workspaceId);
  if (!st.comment_capture.active)
    return { active: false, reason: st.comment_capture.note, posts: 0, recorded: 0 };
  const cfg = await getConfig(db, workspaceId, "linkedin");
  const ctx = await buildContext(db, workspaceId, "linkedin");
  let recorded = 0;
  for (const p of cfg.posts) {
    const comments = await fetchPostComments(ctx, p.urn);
    const r = await captureLinkedinComments(db, workspaceId, comments, {
      jobId: p.jobId ?? null,
      via: "api",
      postUrn: p.urn,
      applyLink: p.applyLink,
    });
    recorded += r.recorded;
  }
  return { active: true, posts: cfg.posts.length, recorded };
}

export async function handleLinkedinEvent(
  db: Db,
  e: EventRow,
  payload: Record<string, unknown>,
): Promise<HandlerResult> {
  const email = String(payload.email ?? "");
  if (!email) throw new PermanentError("No email address in the comment");
  const jobId = (payload.job_id as string | null) ?? null;
  const name = usableName(asString(payload.author)) ?? nameFromEmail(email);
  const r = await submitCaptured({
    workspaceId: e.workspaceId,
    channel: "linkedin",
    externalId: e.externalId,
    jobId,
    submittedBy: (payload.submitted_by as string | null) ?? null,
    fields: { email, fullName: name },
    coverNote: String(payload.text ?? "").slice(0, 1000) || undefined,
    referrer: payload.post ? `linkedin:${String(payload.post).slice(-60)}` : "linkedin:paste",
    consentChannel: "linkedin_comment",
    consentVersion: "linkedin-comment-v1",
    campaign: "comment",
  });
  if (!r.ok) throw new PermanentError(r.error);
  let draftId: string | null = null;
  if (!r.duplicate) {
    let link = asString(payload.apply_link);
    if (!link && jobId) {
      const [j] = await db.select().from(jobs).where(eq(jobs.id, jobId));
      if (j) {
        const site = await siteConfig(db, e.workspaceId);
        const tl = await findOrCreateLink(db, e.workspaceId, j, "linkedin", "comment");
        link = `${site.baseUrl}/j/${jobSlug(j)}?src=linkedin&cmp=comment${tl ? `&tl=${tl.code}` : ""}`;
      }
    }
    draftId = await createDraft(db, {
      workspaceId: e.workspaceId,
      eventId: e.id,
      candidateId: r.candidateId,
      channel: "email",
      to: email,
      template: "linkedin_comment_welcome",
      link,
    });
  }
  return {
    status: r.duplicate ? "duplicate" : "done",
    candidateId: r.candidateId,
    jobId,
    result: { application_id: r.applicationId, draft_id: draftId, reason: r.reason },
  };
}

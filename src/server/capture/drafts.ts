/**
 * Replies drafted for a person to approve. Capture never writes to a candidate on its own: a WhatsApp consent prompt, a "we got your CV"
 * note and the welcome after a LinkedIn comment are drafts. Approving sends through the candidate message provider and records the result.
 */
import { and, desc, eq, gte } from "drizzle-orm";
import type { Actor } from "../ats/ctx";
import { audit, E, fire, need } from "../ats/ctx";
import type { Db } from "../db/client";
import { captureDrafts } from "../db/schema";
import { emit } from "../webhooks/outbound";
import { siteConfig } from "../careers/site";
import { sendCandidateMessage } from "../messaging/candidate-message";
import { decryptText, encryptText } from "../security/crypto";
import { uuidv7 } from "../db/id";
import { addressHash, isSuppressed } from "./suppression";

export const TEMPLATES = {
  whatsapp_cv_prompt: (c: { company: string }) => ({
    body: `Hi! Thanks for writing to ${c.company} careers. Please send your CV here as a PDF or Word file. By sending it you agree that we keep it and read it to consider you for roles, and that we may contact you on this number. Reply STOP any time and we will remove you.`,
  }),
  whatsapp_cv_received: (c: { company: string }) => ({
    body: `Thank you, we have your CV. A person at ${c.company} will read it and get back to you. Reply STOP any time and we will remove you.`,
  }),
  whatsapp_cv_unreadable: (c: { company: string }) => ({
    body: `Hi, we could not read that file. Please send your CV as a PDF or Word document (up to 25 MB). - ${c.company} careers`,
  }),
  linkedin_comment_welcome: (c: { company: string; link?: string }) => ({
    subject: `Thanks for your interest in ${c.company}`,
    body: `Hi, thanks for commenting on our post. Here is where you can apply${c.link ? `: ${c.link}` : ""}. We got your email address from your comment and will only use it to talk to you about this role. If you do not want to hear from us, reply STOP and we will remove you.`,
  }),
} as const;
export type TemplateKey = keyof typeof TEMPLATES;

const aad = (id: string) => `capture_draft:${id}:to`;

export async function createDraft(
  db: Db,
  i: {
    workspaceId: string;
    eventId?: string | null;
    candidateId?: string | null;
    channel: "whatsapp" | "email";
    to: string;
    template: TemplateKey;
    link?: string;
  },
) {
  // honoured before any draft exists: a person who said STOP is not written to again
  if (await isSuppressed(db, i.workspaceId, i.channel, i.to, i.candidateId)) return null;
  const site = await siteConfig(db, i.workspaceId);
  const t = TEMPLATES[i.template]({ company: site.companyName, link: i.link }) as {
    subject?: string;
    body: string;
  };
  const id = uuidv7();
  await db.insert(captureDrafts).values({
    id,
    workspaceId: i.workspaceId,
    eventId: i.eventId ?? null,
    candidateId: i.candidateId ?? null,
    channel: i.channel,
    toEnc: encryptText(i.to, aad(id)),
    toHash: addressHash(i.workspaceId, i.channel, i.to),
    templateKey: i.template,
    subject: t.subject ?? null,
    body: t.body,
  });
  await emit(db, i.workspaceId, "capture.draft_created", {
    draft_id: id,
    channel: i.channel,
    template: i.template,
  }).catch(() => undefined);
  return id;
}

/** Days a sent consent prompt counts as the question the candidate's CV answers. */
export const CONSENT_PROMPT_DAYS = 30;

/** The consent prompt (WhatsApp) was actually sent to this number recently. Its draft id is the proof stored with the consent. */
export async function sentConsentPrompt(
  db: Db,
  workspaceId: string,
  phone: string,
  now = new Date(),
): Promise<string | null> {
  const [d] = await db
    .select({ id: captureDrafts.id })
    .from(captureDrafts)
    .where(
      and(
        eq(captureDrafts.workspaceId, workspaceId),
        eq(captureDrafts.toHash, addressHash(workspaceId, "whatsapp", phone)),
        eq(captureDrafts.templateKey, "whatsapp_cv_prompt"),
        eq(captureDrafts.status, "sent"),
        gte(captureDrafts.decidedAt, new Date(now.getTime() - CONSENT_PROMPT_DAYS * 86_400_000)),
      ),
    )
    .orderBy(desc(captureDrafts.decidedAt))
    .limit(1);
  return d?.id ?? null;
}

const mask = (to: string) =>
  to.includes("@") ? to.replace(/^(.).*(@.*)$/, "$1***$2") : to.replace(/\d(?=\d{3})/g, "*");

export async function listDrafts(actor: Actor, status = "draft", limit = 100) {
  need(actor, "capture.view");
  const rows = await actor.db
    .select()
    .from(captureDrafts)
    .where(and(eq(captureDrafts.workspaceId, actor.workspaceId), eq(captureDrafts.status, status)))
    .orderBy(desc(captureDrafts.createdAt))
    .limit(Math.min(limit, 200));
  return rows.map((r) => ({
    id: r.id,
    channel: r.channel,
    to: mask(decryptText(r.toEnc, aad(r.id))),
    template: r.templateKey,
    subject: r.subject,
    body: r.body,
    status: r.status,
    candidate_id: r.candidateId,
    created_at: r.createdAt.toISOString(),
  }));
}

/** A person's click. Approve sends; discard keeps the record. Only drafts are touched. */
export async function decideDraft(
  actor: Actor,
  id: string,
  decision: "approve" | "discard",
  dryRun = false,
) {
  need(actor, "capture.manage");
  const [d] = await actor.db
    .select()
    .from(captureDrafts)
    .where(and(eq(captureDrafts.id, id), eq(captureDrafts.workspaceId, actor.workspaceId)));
  if (!d) throw E.notFound("No such draft");
  if (d.status !== "draft") throw E.conflict(`This draft is already ${d.status}`);
  const to = decryptText(d.toEnc, aad(d.id));
  const suppressed =
    decision === "approve" &&
    (d.channel === "whatsapp" || d.channel === "email") &&
    (await isSuppressed(actor.db, actor.workspaceId, d.channel, to, d.candidateId));
  if (dryRun)
    return {
      dry_run: true,
      would: suppressed
        ? "refuse: the recipient opted out"
        : decision === "approve"
          ? `send the ${d.channel} message`
          : "discard the draft",
    };
  // claim the draft with one conditional update, so two clicks (or a click and a retry) can never send twice
  const claimed = await actor.db
    .update(captureDrafts)
    .set({
      status: suppressed || decision === "discard" ? "discarded" : "sending",
      decidedBy: actor.userId,
      decidedAt: new Date(),
      ...(suppressed ? { sendResult: { sent: false, reason: "The recipient opted out" } } : {}),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(captureDrafts.id, id),
        eq(captureDrafts.workspaceId, actor.workspaceId),
        eq(captureDrafts.status, "draft"),
      ),
    )
    .returning({ id: captureDrafts.id });
  if (!claimed.length) throw E.conflict("This draft was already decided");
  let sendResult: Record<string, unknown> = suppressed
    ? { sent: false, reason: "The recipient opted out" }
    : {};
  let status = suppressed || decision === "discard" ? "discarded" : "approved";
  if (decision === "approve" && !suppressed) {
    try {
      const r = await sendCandidateMessage({
        workspaceId: actor.workspaceId,
        candidateId: d.candidateId,
        channel: d.channel as "whatsapp" | "email",
        to,
        subject: d.subject ?? undefined,
        body: d.body,
        template: d.templateKey,
      });
      sendResult = { ...r };
      if (r.sent) status = "sent";
      else if (r.blocked) status = "discarded";
    } catch (e) {
      sendResult = { sent: false, error: e instanceof Error ? e.message.slice(0, 200) : "failed" };
      status = "approved";
    }
    await actor.db
      .update(captureDrafts)
      .set({ status, sendResult, updatedAt: new Date() })
      .where(eq(captureDrafts.id, id));
  }
  await audit(
    actor,
    decision === "approve" ? "capture.draft_approved" : "capture.draft_discarded",
    "capture_draft",
    id,
    undefined,
    { status, template: d.templateKey },
  );
  await fire(actor, "capture.draft_created", { draft_id: id, status });
  return { id, status, send: sendResult };
}

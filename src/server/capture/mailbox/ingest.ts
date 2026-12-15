/**
 * Jobs mailbox ingest. Polling is the safety net (every 2 minutes); push notifications only make it faster. A poll RECORDS what it finds
 * in the ledger (cheap, durable) and each message is then read and turned into applications by `handleMailEvent`, which can be retried.
 */
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { buildContext } from "../../connectors/instance";
import { captureEvents, connectors, jobEmailAliases, jobs, users } from "../../db/schema";
import { log } from "../../log";
import { sendOpsAlert } from "../../monitoring/alerts";
import { PermanentError, asString, sha } from "../common";
import { channelGate, setConnectorBypass } from "../gate";
import { recordEvent } from "../ledger";
import { dispatchEvent, type HandlerResult } from "../process";
import { getConfig, getState, patchState, type MailboxConfig } from "../settings";
import { submitCaptured } from "../submit";
import { graphMailbox } from "./graph";
import { gmailMailbox } from "./gmail";
import {
  aliasHits,
  FREE_MAIL_DOMAINS,
  coverNoteOf,
  guardMail,
  senderAuthenticated,
  nameFromEmail,
  readForward,
  resumeAttachments,
  usableName,
} from "./parse";
import type { MailboxAdapter, MailMessage } from "./types";
import type { EventRow } from "../ledger";

let testAdapter: MailboxAdapter | null = null;
/** Tests and demos: use this adapter instead of the connectors. */
export const setMailboxAdapter = (a: MailboxAdapter | null) => {
  testAdapter = a;
  setConnectorBypass("mailbox", !!a);
};

export async function buildAdapter(
  db: Db,
  workspaceId: string,
  cfg: MailboxConfig,
): Promise<MailboxAdapter> {
  if (testAdapter) return testAdapter;
  if (cfg.provider === "google") {
    const ctx = await buildContext(db, workspaceId, "google_workspace");
    if (!ctx.connectorId) throw new PermanentError("Google Workspace is not set up");
    return gmailMailbox(ctx, cfg.mailbox ?? "me");
  }
  const ctx = await buildContext(db, workspaceId, "microsoft_365");
  if (!ctx.connectorId) throw new PermanentError("Microsoft 365 is not set up");
  const mailbox = cfg.mailbox ?? (ctx.config.sharedMailbox as string | undefined);
  if (!mailbox) throw new PermanentError("Set the shared mailbox (for example jobs@example.com)");
  return graphMailbox(ctx, mailbox);
}

/** The mailbox channel is on, its connector is switched on, and a mailbox address is known. */
export async function mailboxReady(db: Db, workspaceId: string): Promise<boolean> {
  if (testAdapter) return true;
  const cfg = await getConfig(db, workspaceId, "mailbox");
  const type = cfg.provider === "google" ? "google_workspace" : "microsoft_365";
  if (!(await channelGate(db, workspaceId, "mailbox", [type])).open) return false;
  const [c] = await db
    .select()
    .from(connectors)
    .where(and(eq(connectors.workspaceId, workspaceId), eq(connectors.type, type)));
  return !!(
    cfg.mailbox ||
    (c?.config as Record<string, unknown>)?.sharedMailbox ||
    cfg.provider === "google"
  );
}

export interface PollResult {
  listed: number;
  recorded: number;
  duplicates: number;
  since: string;
}

/** Look for new mail and put it in the ledger. Safe to run twice at once: the ledger is unique per message. */
export async function pollMailbox(
  db: Db,
  workspaceId: string,
  opts: { now?: Date; dryRun?: boolean; dispatch?: boolean } = {},
): Promise<PollResult> {
  const now = opts.now ?? new Date();
  const cfg = await getConfig(db, workspaceId, "mailbox");
  const gate = await channelGate(db, workspaceId, "mailbox", [
    cfg.provider === "google" ? "google_workspace" : "microsoft_365",
  ]);
  if (!gate.open) return { listed: 0, recorded: 0, duplicates: 0, since: now.toISOString() };
  const state = await getState(db, workspaceId, "mailbox");
  const adapter = await buildAdapter(db, workspaceId, cfg);
  const cursor = asString(state.cursor)
    ? new Date(String(state.cursor))
    : new Date(now.getTime() - 2 * 86_400_000);
  // overlap by five minutes: a message that arrives late in the provider's index is still found, the ledger drops repeats
  const since = new Date(cursor.getTime() - 5 * 60_000);
  const refs = await adapter.list(since);
  let recorded = 0;
  let duplicates = 0;
  let newest = cursor;
  for (const r of refs) {
    if (opts.dryRun) {
      recorded++;
      continue;
    }
    const rec = await recordEvent(db, {
      workspaceId,
      channel: "mailbox",
      kind: "message",
      externalId: r.messageId ? `mid:${r.messageId}` : `${adapter.provider}:${r.id}`,
      threadKey: r.threadId ?? null,
      occurredAt: r.receivedAt ?? null,
      payload: { id: r.id, provider: adapter.provider, message_id: r.messageId ?? null },
    });
    if (rec.fresh) {
      recorded++;
      if (opts.dispatch !== false) await dispatchEvent(db, rec.id);
    } else duplicates++;
    if (r.receivedAt && r.receivedAt > newest) newest = r.receivedAt;
  }
  if (!opts.dryRun)
    await patchState(db, workspaceId, "mailbox", {
      // Gmail does not tell the time at list time: move the cursor to the start of this poll
      cursor: (adapter.provider === "google" ? now : newest).toISOString(),
      lastPollAt: now.toISOString(),
    });
  log.info("mailbox polled", { listed: refs.length, recorded, duplicates });
  return { listed: refs.length, recorded, duplicates, since: since.toISOString() };
}

/** The job (and the channel the alias was made for) a mail was written to. Exact stored aliases win over the pattern. */
async function resolveAlias(db: Db, workspaceId: string, hits: ReturnType<typeof aliasHits>) {
  if (!hits.length) return null;
  const rows = await db
    .select({
      jobId: jobEmailAliases.jobId,
      channel: jobEmailAliases.channel,
      address: jobEmailAliases.address,
    })
    .from(jobEmailAliases)
    .where(
      and(
        eq(jobEmailAliases.workspaceId, workspaceId),
        inArray(
          jobEmailAliases.address,
          hits.map((h) => h.address),
        ),
      ),
    );
  for (const r of rows) {
    const [j] = await db
      .select({ id: jobs.id, status: jobs.status, code: jobs.code })
      .from(jobs)
      .where(eq(jobs.id, r.jobId));
    if (j) return { job: j, channel: r.channel, guess: hits[0].codes[0].code };
  }
  for (const h of hits)
    for (const c of h.codes) {
      const [j] = await db
        .select({ id: jobs.id, status: jobs.status, code: jobs.code })
        .from(jobs)
        .where(and(eq(jobs.workspaceId, workspaceId), sql`upper(${jobs.code}) = ${c.code}`));
      if (j) return { job: j, channel: c.channel, guess: c.code };
    }
  return { job: null, channel: undefined, guess: hits[0].codes[hits[0].codes.length - 1].code };
}

/** Turn one ledger event for a message into applications. */
export async function handleMailEvent(
  db: Db,
  e: EventRow,
  payload: Record<string, unknown>,
): Promise<HandlerResult> {
  const cfg = await getConfig(db, e.workspaceId, "mailbox");
  const adapter = await buildAdapter(db, e.workspaceId, cfg);
  const msg = await adapter.get(String(payload.id));
  if (!msg)
    return { status: "skipped", result: { reason: "The message is no longer in the mailbox" } };

  const guard = guardMail(msg, {
    mailbox: adapter.address,
    aliasPrefix: cfg.aliasPrefix,
    aliasDomain: cfg.aliasDomain,
    blockedSenders: cfg.blockedSenders,
  });
  if (guard.skip) {
    await adapter.mark(msg.id, "skipped");
    return { status: "skipped", result: { reason: guard.reason, guard: guard.kind } };
  }

  const sender = msg.from!.email;
  const senderHash = sha(sender).slice(0, 16);
  const [staffUser] = await db.select({ id: users.id }).from(users).where(eq(users.email, sender));
  const senderDomain = sender.split("@")[1];
  // staff are trusted only when the mail is authenticated: a bare From header proves nothing and anyone can write one
  const authed = senderAuthenticated(msg);
  const claimsStaff = !!staffUser || cfg.staffDomains.includes(senderDomain);
  const staff = authed && claimsStaff;
  const fwd = staff ? readForward(msg) : { forwarded: false as const };
  const authNote = !authed
    ? claimsStaff
      ? "Sender claims to be staff but the mail is not authenticated: read as an outside candidate"
      : "Sender not authenticated (no dmarc=pass)"
    : undefined;
  let note: string | undefined;

  // caps that do not depend on the (forgeable) From address: the whole mailbox per hour, and one sender domain per hour
  const hourAgo = new Date(Date.now() - 3_600_000);
  const recent = and(
    eq(captureEvents.workspaceId, e.workspaceId),
    eq(captureEvents.channel, "mailbox"),
    gte(captureEvents.receivedAt, hourAgo),
    sql`${captureEvents.id} <> ${e.id}`,
    sql`${captureEvents.result}->>'sender_hash' is not null`,
  );
  const capHit = async (reason: string, kind: "global" | "domain") => {
    await adapter.mark(msg.id, "skipped");
    await throttleAlert(db, e.workspaceId, kind, senderDomain, reason);
    return {
      status: "skipped" as const,
      result: { reason, sender_hash: senderHash, sender_domain: senderDomain },
    };
  };
  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(captureEvents)
    .where(recent);
  if (total >= cfg.maxPerHour)
    return capHit(`More than ${cfg.maxPerHour} mails an hour reached the mailbox`, "global");
  if (!staff && !FREE_MAIL_DOMAINS.has(senderDomain)) {
    const [{ n }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(captureEvents)
      .where(and(recent, sql`${captureEvents.result}->>'sender_domain' = ${senderDomain}`));
    if (n >= cfg.maxPerDomainPerHour)
      return capHit(
        `More than ${cfg.maxPerDomainPerHour} mails an hour from ${senderDomain}`,
        "domain",
      );
  }

  // too many from one sender in an hour: a loop or abuse. Staff forwarding a stack of CVs is exempt.
  if (!staff) {
    const [{ n }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(captureEvents)
      .where(and(recent, sql`${captureEvents.result}->>'sender_hash' = ${senderHash}`));
    if (n >= cfg.maxPerSenderPerHour) {
      await adapter.mark(msg.id, "skipped");
      return {
        status: "skipped",
        result: {
          reason: `More than ${cfg.maxPerSenderPerHour} mails an hour from one sender`,
          sender_hash: senderHash,
          sender_domain: senderDomain,
        },
      };
    }
  }

  const files = resumeAttachments(msg);
  // thread dedupe: a reply in a thread we already captured, with nothing new attached
  if (e.threadKey && !files.length) {
    const [prev] = await db
      .select({ id: captureEvents.id })
      .from(captureEvents)
      .where(
        and(
          eq(captureEvents.workspaceId, e.workspaceId),
          eq(captureEvents.channel, "mailbox"),
          eq(captureEvents.threadKey, e.threadKey),
          eq(captureEvents.status, "done"),
          sql`${captureEvents.result}->>'sender_hash' = ${senderHash}`,
          sql`${captureEvents.id} <> ${e.id}`,
        ),
      );
    if (prev) {
      await adapter.mark(msg.id, "skipped");
      return {
        status: "duplicate",
        result: {
          reason: "Same thread as an application we already have",
          sender_hash: senderHash,
          sender_domain: senderDomain,
          thread_of: prev.id,
        },
      };
    }
  }

  // which job: per-job alias first, then the mailbox default
  const alias = await resolveAlias(db, e.workspaceId, aliasHits(msg, cfg));
  let job = alias?.job ?? null;
  if (alias && !job) note = `No job matches the address (${alias.guess}); filed under the default`;
  if (job && job.status !== "open") {
    note = `${job.code} is not open; filed under the default`;
    job = null;
  }
  const jobId = job?.id ?? cfg.defaultJobId ?? null;
  const poolId = jobId ? null : (cfg.defaultPoolId ?? null);

  // a colleague's own address is never the candidate's: with a forward we read the original sender, otherwise the resume decides
  const candidateAddr = fwd.forwarded ? fwd.original : staff ? undefined : msg.from!;
  const cover = coverNoteOf(msg.bodyText);
  const base = {
    workspaceId: e.workspaceId,
    channel: "mailbox" as const,
    externalId: e.externalId,
    jobId,
    poolId,
    referrer: fwd.forwarded ? "forwarded by staff" : `mail:${senderDomain}`,
    submittedBy: staff ? (staffUser?.id ?? null) : null,
    attributionSource: alias?.channel,
    consentChannel: "email_application",
    consentVersion: "mailbox-v1",
    unverifiedIdentity: !authed,
  };
  const fields = (a: typeof candidateAddr) =>
    a ? { email: a.email, fullName: usableName(a.name) } : undefined;

  const applicationIds: string[] = [];
  let candidateId: string | null = null;
  let anyNew = false;
  const errors: string[] = [];
  const pendingReview: { itemId: string; reason: string | null }[] = [];
  // direct mail: the best resume is the application. Staff forwarding: every resume is a different person.
  const chosen = staff && fwd.forwarded ? files.slice(0, cfg.maxAttachments) : files.slice(0, 1);
  for (const f of chosen) {
    const bytes = await adapter.attachment(msg.id, f.id);
    const r = await submitCaptured({
      ...base,
      resume: { filename: f.name, bytes },
      fields: staff && fwd.forwarded && chosen.length > 1 ? undefined : fields(candidateAddr),
      coverNote: cover || undefined,
      part: sha(bytes).slice(0, 12),
    });
    if (!r.ok) errors.push(r.error);
    else if (!r.candidateId && r.status === "needs_review") pendingReview.push(r);
    else {
      if (r.applicationId) applicationIds.push(r.applicationId);
      candidateId ??= r.candidateId;
      if (!r.duplicate) anyNew = true;
    }
  }
  if (!chosen.length) {
    // no resume file: the sender and the note are all we have. A person decides in the review screen.
    const a = candidateAddr;
    if (a && (cfg.bodyAsResume ? msg.bodyText.length > 400 : true)) {
      const useBody = cfg.bodyAsResume && msg.bodyText.length > 400;
      const r = await submitCaptured({
        ...base,
        resume: useBody
          ? {
              filename: "email-body.txt",
              bytes: new TextEncoder().encode(msg.bodyText.slice(0, 20000)),
            }
          : undefined,
        fields: { email: a.email, fullName: usableName(a.name) ?? nameFromEmail(a.email) },
        coverNote: cover || undefined,
        part: "body",
      });
      if (!r.ok) errors.push(r.error);
      else if (!r.candidateId && r.status === "needs_review") pendingReview.push(r);
      else {
        if (r.applicationId) applicationIds.push(r.applicationId);
        candidateId ??= r.candidateId;
        if (!r.duplicate) anyNew = true;
        note ??= "No resume attached: a person should ask for one";
      }
    }
  }
  if (!applicationIds.length && !candidateId && pendingReview.length) {
    // intake held it for a person (for example the sender is unverified and the e-mail matches someone): nothing was added to anyone
    await adapter.mark(msg.id, "processed");
    return {
      status: "skipped",
      result: {
        reason: pendingReview[0].reason ?? "Waiting for a person in the intake review",
        needs_review: true,
        intake_item_ids: pendingReview.map((p) => p.itemId),
        sender_hash: senderHash,
        sender_domain: senderDomain,
        authenticated: authed,
      },
    };
  }
  if (!applicationIds.length && !candidateId) {
    // nothing could be saved. Candidate-side problems (empty file, wrong type) are permanent; the sender gets no automatic reply.
    throw new PermanentError(errors[0] ?? "No resume and no usable sender in the message");
  }
  await adapter.mark(msg.id, "processed");
  return {
    status: anyNew ? "done" : "duplicate",
    candidateId,
    jobId,
    result: {
      application_id: applicationIds[0] ?? null,
      application_ids: applicationIds,
      files: chosen.length,
      forwarded_by: fwd.forwarded ? "staff" : null,
      sender_hash: senderHash,
      sender_domain: senderDomain,
      authenticated: authed,
      note: [authNote, note].filter(Boolean).join(". ") || undefined,
      reason: anyNew ? null : "Already in Magnet",
    },
  };
}

export type { MailMessage };

/** Tell the ops chat once an hour per kind that a cap held mail back (a flood, a loop, or someone trying to bury real applications). */
async function throttleAlert(
  db: Db,
  workspaceId: string,
  kind: "global" | "domain",
  domain: string,
  reason: string,
) {
  const key = `throttleAlertAt_${kind}`;
  const state = await getState(db, workspaceId, "mailbox");
  const last = state[key] as string | undefined;
  if (last && Date.now() - new Date(last).getTime() < 3_600_000) return;
  await patchState(db, workspaceId, "mailbox", { [key]: new Date().toISOString() });
  await sendOpsAlert("capture", `Jobs mailbox throttled: ${reason}. Check the capture dashboard.`, {
    db,
    workspaceId,
  }).catch(() => undefined);
  log.warn("mailbox throttled", { kind, domain });
}

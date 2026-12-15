/**
 * Employer verification (plan 7.17): an email to a past employer's HR with a secure reply form, reminders, and the answer stored on the
 * application. The reply is information from an outside person: it is stored as text, shown escaped, never treated as instructions, and
 * differences from what the candidate claimed are listed as "to verify", never as a verdict.
 */
import { parseIn } from "../offers/parse";
import { createHash, randomBytes } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { applications, candidates, verificationRequests } from "../db/schema";
import { E, audit, fire, need, uuidOr404, type Actor } from "../ats/ctx";
import { applicationScope } from "../ats/access";
import { decField, encField } from "../ats/pii";
import { appUrl } from "../env";
import { sendCandidateMessage } from "../messaging/candidate-message";
import { hit } from "../careers/guards";
import { hasConsent } from "./consent";

export const REMINDER_EVERY_DAYS = 3;
export const MAX_REMINDERS = 2;
export const EXPIRES_AFTER_DAYS = 14;

const Month = z.string().regex(/^\d{4}-\d{2}(-\d{2})?$/, "Use yyyy-mm or yyyy-mm-dd");
export const ClaimInput = z.object({
  title: z.string().trim().max(120).optional(),
  from: Month.optional(),
  to: Month.optional(),
});
export const EmployerInput = z.object({
  employer_name: z.string().trim().min(2).max(120),
  contact_name: z.string().trim().max(120).optional(),
  contact_email: z.string().trim().toLowerCase().email().max(200),
  claim: ClaimInput.default({}),
  /** false saves a draft and sends nothing */
  send: z.boolean().default(true),
});
export const ReplyInput = z.object({
  confirms: z.enum(["yes", "partly", "no"]),
  title: z.string().trim().max(120).optional(),
  from: Month.optional(),
  to: Month.optional(),
  reason_for_leaving: z.string().trim().max(500).optional(),
  rehire: z.enum(["yes", "no", "unsure", "prefer_not_to_say"]).optional(),
  note: z.string().trim().max(1500).optional(),
  replier_name: z.string().trim().max(120).optional(),
  replier_title: z.string().trim().max(120).optional(),
});
type Reply = z.infer<typeof ReplyInput>;

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
const aadEmail = (id: string) => `verification:${id}:email`;

type Row = typeof verificationRequests.$inferSelect;
const monthsBetween = (a: string, b: string) => {
  const [ay, am] = a.split("-").map(Number);
  const [by, bm] = b.split("-").map(Number);
  return Math.abs((ay - by) * 12 + (am - bm));
};
const norm = (s: string | undefined) =>
  (s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Items to verify: what the employer said that differs from the claim. Plain sentences, no verdicts. */
export function compareClaim(claim: z.infer<typeof ClaimInput>, r: Reply): string[] {
  const out: string[] = [];
  if (r.confirms === "no")
    out.push("The employer says they cannot confirm this person worked there.");
  if (r.confirms === "partly") out.push("The employer confirms only part of what was claimed.");
  if (
    claim.title &&
    r.title &&
    norm(claim.title) !== norm(r.title) &&
    !norm(r.title).includes(norm(claim.title)) &&
    !norm(claim.title).includes(norm(r.title))
  )
    out.push(`Job title differs: claimed "${claim.title}", employer says "${r.title}".`);
  if (claim.from && r.from && monthsBetween(claim.from.slice(0, 7), r.from.slice(0, 7)) >= 2)
    out.push(
      `Start date differs by ${monthsBetween(claim.from.slice(0, 7), r.from.slice(0, 7))} months.`,
    );
  if (claim.to && r.to && monthsBetween(claim.to.slice(0, 7), r.to.slice(0, 7)) >= 2)
    out.push(
      `End date differs by ${monthsBetween(claim.to.slice(0, 7), r.to.slice(0, 7))} months.`,
    );
  if (r.rehire === "no")
    out.push("The employer says they would not rehire. Read the note before deciding anything.");
  return out;
}

const view = (v: Row, staff = true) => ({
  id: v.id,
  application_id: v.applicationId,
  employer_name: v.employerName,
  contact_name: v.contactName,
  contact_email: staff ? maskEmail(decField(v.contactEmailEnc, aadEmail(v.id)) ?? "") : undefined,
  claim: v.claim,
  status: v.status,
  sent_at: v.sentAt?.toISOString() ?? null,
  reminders: v.reminders,
  last_reminder_at: v.lastReminderAt?.toISOString() ?? null,
  expires_at: v.tokenExpiresAt?.toISOString() ?? null,
  replied_at: v.repliedAt?.toISOString() ?? null,
  reply_via: v.replyVia,
  reply: v.reply,
  to_verify: v.discrepancies as string[],
  created_at: v.createdAt.toISOString(),
});
const maskEmail = (e: string) => e.replace(/^(.).*(@.*)$/, "$1***$2");

async function appFor(actor: Actor, applicationId: string) {
  const [a] = await actor.db
    .select({
      id: applications.id,
      candidateId: applications.candidateId,
      jobId: applications.jobId,
      status: applications.status,
    })
    .from(applications)
    .where(
      and(
        eq(applications.id, uuidOr404(applicationId, "application")),
        eq(applications.workspaceId, actor.workspaceId),
        applicationScope(actor, "applications"),
      ),
    );
  if (!a) throw E.notFound("No such application");
  return a;
}
async function loadRow(actor: Actor, id: string) {
  const [v] = await actor.db
    .select()
    .from(verificationRequests)
    .where(
      and(
        eq(verificationRequests.id, uuidOr404(id, "verification")),
        eq(verificationRequests.workspaceId, actor.workspaceId),
      ),
    );
  if (!v) throw E.notFound("No such verification request");
  await appFor(actor, v.applicationId);
  return v;
}

export async function listEmployerVerifications(actor: Actor, applicationId: string) {
  need(actor, "verification.view");
  const a = await appFor(actor, applicationId);
  const rows = await actor.db
    .select()
    .from(verificationRequests)
    .where(eq(verificationRequests.applicationId, a.id))
    .orderBy(asc(verificationRequests.createdAt));
  return { verifications: rows.map((r) => view(r)) };
}

async function sendEmail(db: Db, v: Row, token: string, kind: "first" | "reminder") {
  const to = decField(v.contactEmailEnc, aadEmail(v.id));
  if (!to) throw new Error("no contact email");
  const [cand] = await db
    .select({ name: candidates.fullName })
    .from(candidates)
    .where(eq(candidates.id, v.candidateId));
  const link = `${appUrl()}/v/${token}`;
  const claim = (v.claim ?? {}) as z.infer<typeof ClaimInput>;
  const out = await sendCandidateMessage({
    workspaceId: v.workspaceId,
    channel: "email",
    to,
    template: kind === "first" ? "employer_verification" : "employer_verification_reminder",
    subject:
      kind === "first"
        ? `Employment check for ${cand?.name ?? "a former employee"}`
        : `Reminder: employment check for ${cand?.name ?? "a former employee"}`,
    body: [
      `Hello${v.contactName ? ` ${v.contactName}` : ""},`,
      "",
      `${cand?.name ?? "A former employee"} has applied for a job at our company and gave ${v.employerName} as an employer${claim.title ? ` (role: ${claim.title})` : ""}. They agreed that we may check this with you.`,
      "",
      "It takes about two minutes. Please answer here:",
      link,
      "",
      "The link works for 14 days and you can answer once. We only ask about job title, dates and reason for leaving. If you did not expect this email, you can ignore it.",
    ].join("\n"),
  });
  // no provider took the message (for example the console provider in production): the employer never got the link
  if (!out.sent) throw new Error("the email was not sent: no email provider is set up");
}

class ConsentWithdrawn extends Error {}
/**
 * The candidate's agreement must still stand at the moment an email leaves, not only when the check was created. When it was withdrawn
 * the request is cancelled (the employer's link stops working) and nothing is sent.
 */
async function requireConsent(db: Db, v: Row) {
  if (await hasConsent(db, v.candidateId, "verification")) return;
  await db
    .update(verificationRequests)
    .set({ status: "cancelled", tokenHash: null })
    .where(
      and(
        eq(verificationRequests.id, v.id),
        inArray(verificationRequests.status, ["draft", "sent"]),
      ),
    );
  await writeAuditLite(db, v, "verification.employer_cancelled_no_consent", "consent withdrawn");
  throw new ConsentWithdrawn();
}
const NO_CONSENT =
  "The candidate has withdrawn their agreement to employer checks, so this check was cancelled and nothing was sent.";

/** The candidate withdrew a consent: employer checks and background checks that still run for them are cancelled. */
export async function cancelOpenVerifications(db: Db, workspaceId: string, candidateId: string) {
  const open = await db
    .select()
    .from(verificationRequests)
    .where(
      and(
        eq(verificationRequests.workspaceId, workspaceId),
        eq(verificationRequests.candidateId, candidateId),
        inArray(verificationRequests.status, ["draft", "sent"]),
      ),
    );
  for (const v of open) {
    await db
      .update(verificationRequests)
      .set({ status: "cancelled", tokenHash: null })
      .where(
        and(
          eq(verificationRequests.id, v.id),
          inArray(verificationRequests.status, ["draft", "sent"]),
        ),
      );
    await writeAuditLite(db, v, "verification.employer_cancelled_no_consent", "consent withdrawn");
  }
  return open.length;
}

export async function createEmployerVerification(
  actor: Actor,
  applicationId: string,
  input: z.input<typeof EmployerInput>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "verification.manage");
  const p = parseIn(EmployerInput, input);
  const a = await appFor(actor, applicationId);
  if (!(await hasConsent(actor.db, a.candidateId, "verification")))
    throw E.conflict(
      "The candidate has not agreed to employer checks yet. Ask them to tick it in their portal, or record their agreement first.",
    );
  const dup = await actor.db
    .select({ id: verificationRequests.id })
    .from(verificationRequests)
    .where(
      and(
        eq(verificationRequests.applicationId, a.id),
        inArray(verificationRequests.status, ["draft", "sent"]),
        eq(verificationRequests.employerName, p.employer_name),
      ),
    );
  if (dup.length) throw E.conflict(`A check for ${p.employer_name} is already open`);
  if (opts.dryRun)
    return {
      dry_run: true,
      would: p.send
        ? `Email ${p.employer_name} a secure reply form`
        : `Save a draft check for ${p.employer_name}`,
      claim: p.claim,
    };
  const id = (await import("../db/id")).uuidv7();
  const token = randomBytes(32).toString("base64url");
  const [row] = await actor.db
    .insert(verificationRequests)
    .values({
      id,
      workspaceId: actor.workspaceId,
      applicationId: a.id,
      candidateId: a.candidateId,
      employerName: p.employer_name,
      contactName: p.contact_name ?? null,
      contactEmailEnc: encField(p.contact_email, aadEmail(id))!,
      claim: p.claim,
      status: p.send ? "sent" : "draft",
      tokenHash: p.send ? hashToken(token) : null,
      tokenExpiresAt: p.send ? new Date(Date.now() + EXPIRES_AFTER_DAYS * 86_400_000) : null,
      sentAt: p.send ? new Date() : null,
      createdBy: actor.userId,
    })
    .returning();
  if (p.send) {
    try {
      await sendEmail(actor.db, row, token, "first");
    } catch {
      await actor.db
        .update(verificationRequests)
        .set({ status: "draft", tokenHash: null, sentAt: null })
        .where(eq(verificationRequests.id, row.id));
      throw E.conflict(
        "The email could not be sent. The check is saved as a draft: send it again.",
      );
    }
  }
  await audit(actor, "verification.employer_created", "application", a.id, undefined, {
    verification_id: row.id,
    employer: p.employer_name,
    sent: p.send,
  });
  if (p.send)
    await fire(actor, "verification.employer_sent", {
      application_id: a.id,
      candidate_id: a.candidateId,
      verification_id: row.id,
    });
  return view(row);
}

export async function sendDraftVerification(
  actor: Actor,
  id: string,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "verification.manage");
  const v = await loadRow(actor, id);
  if (v.status !== "draft") throw E.conflict("Only a draft can be sent");
  if (opts.dryRun) return { dry_run: true, would: `Email ${v.employerName} a secure reply form` };
  try {
    await requireConsent(actor.db, v);
  } catch (e) {
    if (e instanceof ConsentWithdrawn) throw E.conflict(NO_CONSENT);
    throw e;
  }
  const token = randomBytes(32).toString("base64url");
  const [row] = await actor.db
    .update(verificationRequests)
    .set({
      status: "sent",
      tokenHash: hashToken(token),
      tokenExpiresAt: new Date(Date.now() + EXPIRES_AFTER_DAYS * 86_400_000),
      sentAt: new Date(),
    })
    .where(and(eq(verificationRequests.id, v.id), eq(verificationRequests.status, "draft")))
    .returning();
  if (!row) throw E.conflict("Someone else just sent this");
  try {
    await sendEmail(actor.db, row, token, "first");
  } catch {
    await actor.db
      .update(verificationRequests)
      .set({ status: "draft", tokenHash: null, tokenExpiresAt: null, sentAt: null })
      .where(eq(verificationRequests.id, row.id));
    throw E.conflict("The email could not be sent. The check is still a draft: send it again.");
  }
  await audit(actor, "verification.employer_sent", "application", v.applicationId, undefined, {
    verification_id: v.id,
  });
  await fire(actor, "verification.employer_sent", {
    application_id: v.applicationId,
    candidate_id: v.candidateId,
    verification_id: v.id,
  });
  return view(row);
}

/** A reminder carries a fresh link and cancels the old one (the old link stops working). */
export async function remindVerification(
  actor: Actor,
  id: string,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "verification.manage");
  const v = await loadRow(actor, id);
  if (v.status !== "sent") throw E.conflict("Only an open request can be chased");
  if (opts.dryRun)
    return {
      dry_run: true,
      would: `Send ${v.employerName} a reminder (${v.reminders} sent so far)`,
    };
  try {
    return view(await doRemind(actor.db, v, actor.label));
  } catch (e) {
    if (e instanceof ConsentWithdrawn) throw E.conflict(NO_CONSENT);
    throw E.conflict("The reminder could not be sent. The earlier link still works.");
  }
}

async function doRemind(db: Db, v: Row, via: string, now = new Date()) {
  await requireConsent(db, v);
  const token = randomBytes(32).toString("base64url");
  const [row] = await db
    .update(verificationRequests)
    .set({ tokenHash: hashToken(token), reminders: v.reminders + 1, lastReminderAt: now })
    .where(and(eq(verificationRequests.id, v.id), eq(verificationRequests.status, "sent")))
    .returning();
  if (!row) return v;
  try {
    await sendEmail(db, row, token, "reminder");
  } catch (e) {
    // the employer got nothing: give back the old link and the old count
    await db
      .update(verificationRequests)
      .set({ tokenHash: v.tokenHash, reminders: v.reminders, lastReminderAt: v.lastReminderAt })
      .where(eq(verificationRequests.id, v.id));
    throw e;
  }
  await writeAuditLite(db, row, "verification.employer_reminded", via);
  return row;
}
async function writeAuditLite(db: Db, v: Row, action: string, via: string) {
  const { writeAudit } = await import("../services/audit");
  await writeAudit(db, {
    workspaceId: v.workspaceId,
    actorLabel: via,
    action,
    entityType: "application",
    entityId: v.applicationId,
    after: { verification_id: v.id, reminders: v.reminders },
  });
}

export async function cancelVerification(
  actor: Actor,
  id: string,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "verification.manage");
  const v = await loadRow(actor, id);
  if (!["draft", "sent"].includes(v.status)) throw E.conflict("This request is already closed");
  if (opts.dryRun)
    return {
      dry_run: true,
      would: `Cancel the check with ${v.employerName}; their link stops working`,
    };
  const [row] = await actor.db
    .update(verificationRequests)
    .set({ status: "cancelled", tokenHash: null })
    .where(eq(verificationRequests.id, v.id))
    .returning();
  await audit(actor, "verification.employer_cancelled", "application", v.applicationId, undefined, {
    verification_id: v.id,
  });
  return view(row);
}

/** A person writes down an answer that came by email or phone. */
export async function recordReply(
  actor: Actor,
  id: string,
  reply: z.input<typeof ReplyInput>,
  via: "email" | "phone",
  opts: { dryRun?: boolean; human?: boolean } = {},
) {
  need(actor, "verification.manage");
  const r = parseIn(ReplyInput, reply);
  const v = await loadRow(actor, id);
  if (!["draft", "sent", "expired"].includes(v.status))
    throw E.conflict("This request already has an answer or was cancelled");
  // an answer written down by hand is evidence the gate relies on: a person in the web app writes it, an API key or agent cannot
  if (!opts.human && !opts.dryRun)
    throw E.forbidden(
      "Writing down an employer's answer needs a person in the Magnet web app. An API key or agent cannot do it.",
    );
  if (opts.dryRun)
    return {
      dry_run: true,
      requires_web_session: !opts.human,
      would: `Record the ${via} answer from ${v.employerName}`,
      to_verify: compareClaim((v.claim ?? {}) as never, r),
    };
  const row = await saveReply(actor.db, v, r, via, actor.label);
  await audit(
    actor,
    "verification.employer_reply_recorded",
    "application",
    v.applicationId,
    undefined,
    { verification_id: v.id, via },
  );
  return view(row);
}

async function saveReply(db: Db, v: Row, r: Reply, via: "form" | "email" | "phone", who: string) {
  const to_verify = compareClaim((v.claim ?? {}) as never, r);
  const [row] = await db
    .update(verificationRequests)
    .set({
      status: "replied",
      repliedAt: new Date(),
      replyVia: via,
      reply: { ...r, recorded_by: who },
      discrepancies: to_verify,
      tokenHash: null,
    })
    .where(
      and(
        eq(verificationRequests.id, v.id),
        inArray(verificationRequests.status, ["draft", "sent", "expired"]),
      ),
    )
    .returning();
  if (!row) throw new SaveConflict();
  await fire({ db, workspaceId: v.workspaceId } as Actor, "verification.employer_replied", {
    application_id: v.applicationId,
    candidate_id: v.candidateId,
    verification_id: v.id,
    items_to_verify: to_verify.length,
  });
  return row;
}
class SaveConflict extends Error {
  status = 409;
}

// ---- the public reply form ------------------------------------------------------------------------------------------------------------

export class PublicError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
const GONE = new PublicError(404, "This link is not valid any more.");

async function byToken(db: Db, token: string): Promise<Row> {
  if (!token || token.length > 100) throw GONE;
  const [v] = await db
    .select()
    .from(verificationRequests)
    .where(eq(verificationRequests.tokenHash, hashToken(token)));
  if (!v) throw GONE;
  if (v.status === "replied")
    throw new PublicError(410, "This question was already answered. Thank you.");
  if (v.status !== "sent") throw GONE;
  if (v.tokenExpiresAt && v.tokenExpiresAt.getTime() < Date.now())
    throw new PublicError(410, "This link has expired. Please ask the sender for a new one.");
  return v;
}

/** What the employer sees: the candidate's name and what they claimed. Nothing else about the candidate. */
export async function describeForm(db: Db, token: string, ip: string | null) {
  if (!hit(`vf:ip:${ip ?? "?"}`, 120, 60_000) || !hit(`vf:tok:${token.slice(0, 12)}`, 60, 60_000))
    throw new PublicError(429, "Too many requests. Please wait a moment.");
  const v = await byToken(db, token);
  const [cand] = await db
    .select({ name: candidates.fullName })
    .from(candidates)
    .where(eq(candidates.id, v.candidateId));
  return {
    employer_name: v.employerName,
    candidate_name: cand?.name ?? "",
    claim: v.claim,
    contact_name: v.contactName,
  };
}

export async function submitForm(db: Db, token: string, body: unknown, ip: string | null) {
  if (!hit(`vf:ip:${ip ?? "?"}`, 120, 60_000) || !hit(`vf:post:${token.slice(0, 12)}`, 10, 60_000))
    throw new PublicError(429, "Too many requests. Please wait a moment.");
  const parsed = ReplyInput.safeParse(body);
  if (!parsed.success)
    throw new PublicError(400, parsed.error.issues[0]?.message ?? "Please check your answers");
  const v = await byToken(db, token);
  try {
    await saveReply(db, v, parsed.data, "form", parsed.data.replier_name ?? "employer (form)");
  } catch {
    throw new PublicError(409, "This question was just answered. Thank you.");
  }
  await writeAuditLite(db, v, "verification.employer_replied", "employer (form)");
  return { ok: true };
}

// ---- the timer ------------------------------------------------------------------------------------------------------------------------

/** Daily: remind open requests (every 3 days, at most twice) and expire those past 14 days. */
export async function chaseVerifications(db: Db, workspaceId: string, now = new Date()) {
  const out = { reminded: 0, expired: 0 };
  const day = 86_400_000;
  const open = await db
    .select()
    .from(verificationRequests)
    .where(
      and(
        eq(verificationRequests.workspaceId, workspaceId),
        eq(verificationRequests.status, "sent"),
      ),
    );
  for (const v of open) {
    if (v.tokenExpiresAt && v.tokenExpiresAt.getTime() < now.getTime()) {
      await db
        .update(verificationRequests)
        .set({ status: "expired", tokenHash: null })
        .where(and(eq(verificationRequests.id, v.id), eq(verificationRequests.status, "sent")));
      await writeAuditLite(db, v, "verification.employer_expired", "timer");
      out.expired++;
      continue;
    }
    const last = (v.lastReminderAt ?? v.sentAt)?.getTime() ?? 0;
    if (v.reminders < MAX_REMINDERS && now.getTime() - last >= REMINDER_EVERY_DAYS * day) {
      try {
        await doRemind(db, v, "timer", now);
        out.reminded++;
      } catch {
        /* next day */
      }
    }
  }
  return out;
}

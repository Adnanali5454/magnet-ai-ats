/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Invites (plan 7.15): by link, e-mail or WhatsApp (through the candidate messaging abstraction, console provider in development),
 * single or bulk, reminders as queue jobs, accessibility extra time per candidate. The token is random, only its hash is stored, it
 * opens exactly one attempt of one test and expires. WhatsApp needs the candidate's WhatsApp consent.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { assessmentInvites, assessments, candidates, consents, jobs } from "../db/schema";
import { applicationScope } from "../ats/access";
import { aadCandidate, decField, encField } from "../ats/pii";
import { audit, E, fire, need, uuidOr404, type Actor } from "../ats/ctx";
import { appUrl } from "../env";
import { sendCandidateMessage } from "../messaging/candidate-message";
import { loadAssessment } from "./builder";
import { aliasOf, blindedApplications } from "../screening/blind";

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");
export const testLink = (token: string) => `${appUrl()}/t/${token}`;

export const InviteInput = z.object({
  application_ids: z.array(z.string().uuid()).min(1).max(500),
  channel: z.enum(["link", "email", "whatsapp"]).default("link"),
  expires_in_days: z.number().int().min(1).max(60).optional(),
  /** accessibility mode: extra time for these candidates, percent of the test time */
  extra_time_pct: z.number().int().min(0).max(300).default(0),
});
export type InviteInput = z.input<typeof InviteInput>;

const minutesOf = (a: typeof assessments.$inferSelect) =>
  a.timeLimitMin ?? (a.mode === "take_home" ? null : null);

function messageFor(
  a: typeof assessments.$inferSelect,
  jobTitle: string | null,
  first: string,
  link: string,
  channel: "email" | "whatsapp",
  days: number,
) {
  const mins = minutesOf(a);
  const when =
    a.mode === "take_home"
      ? `You have ${days} days to finish.`
      : mins
        ? `It takes about ${mins} minutes.`
        : "";
  const body = `Hi ${first}, the company would like you to take a short test${jobTitle ? ` for the ${jobTitle} role` : ""}: ${a.name}. ${when} Open this link when you are ready: ${link}`;
  return channel === "email"
    ? { subject: `Your test for ${jobTitle ?? "your application"}`, body }
    : { body };
}

export async function createInvites(
  actor: Actor,
  assessmentId: string,
  raw: InviteInput,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "assessments.manage");
  const input = InviteInput.parse(raw);
  const a = await loadAssessment(actor, assessmentId, "assessments.manage");
  if (a.status !== "published") throw E.conflict("Publish the test before inviting people");
  const days = input.expires_in_days ?? (a.mode === "take_home" ? a.takeHomeDays : 7);
  const scope = applicationScope(actor, "ap");
  const apps = await actor.db.execute<Record<string, any>>(sql`
    select ap.id, ap.candidate_id, ap.job_id, ap.status, c.full_name, c.email_enc, c.phone_enc
    from applications ap join candidates c on c.id = ap.candidate_id
    where ap.workspace_id = ${actor.workspaceId} and ap.id in (${sql.join(
      input.application_ids.map((i) => sql`${i}`),
      sql`, `,
    )})
      ${scope ? sql`and ${scope}` : sql``}`);
  const byId = new Map([...apps].map((r) => [r.id as string, r]));
  const [job] = a.jobId
    ? await actor.db.select({ title: jobs.title }).from(jobs).where(eq(jobs.id, a.jobId))
    : [];
  const active = await actor.db
    .select({ applicationId: assessmentInvites.applicationId })
    .from(assessmentInvites)
    .where(
      and(
        eq(assessmentInvites.assessmentId, a.id),
        inArray(assessmentInvites.status, ["sent", "started"]),
        inArray(assessmentInvites.applicationId, input.application_ids),
      ),
    );
  const done = await actor.db
    .select({ applicationId: assessmentInvites.applicationId })
    .from(assessmentInvites)
    .where(
      and(
        eq(assessmentInvites.assessmentId, a.id),
        eq(assessmentInvites.status, "completed"),
        inArray(assessmentInvites.applicationId, input.application_ids),
      ),
    );
  const activeSet = new Set(active.map((x) => x.applicationId));
  const doneSet = new Set(done.map((x) => x.applicationId));

  const skipped: { application_id: string; reason: string; invite_id?: string }[] = [];
  const todo: { id: string; row: Record<string, any>; contact: string | null }[] = [];
  for (const id of input.application_ids) {
    const row = byId.get(id);
    if (!row) skipped.push({ application_id: id, reason: "not found or not yours to see" });
    else if (row.status !== "active")
      skipped.push({ application_id: id, reason: `application is ${row.status}` });
    else if (a.jobId && row.job_id !== a.jobId)
      skipped.push({ application_id: id, reason: "belongs to a different job than this test" });
    else if (activeSet.has(id))
      skipped.push({ application_id: id, reason: "already has an open invite" });
    else if (doneSet.has(id))
      skipped.push({ application_id: id, reason: "already finished this test" });
    else {
      let contact: string | null = null;
      if (input.channel === "email")
        contact = decField(row.email_enc, aadCandidate(row.candidate_id, "email"));
      if (input.channel === "whatsapp")
        contact = decField(row.phone_enc, aadCandidate(row.candidate_id, "phone"));
      if (input.channel !== "link" && !contact) {
        skipped.push({
          application_id: id,
          reason: `no ${input.channel === "email" ? "email address" : "phone number"} on file`,
        });
        continue;
      }
      if (input.channel === "whatsapp") {
        const [c] = await actor.db
          .select({ given: consents.given, withdrawnAt: consents.withdrawnAt })
          .from(consents)
          .where(and(eq(consents.candidateId, row.candidate_id), eq(consents.purpose, "whatsapp")))
          .orderBy(desc(consents.createdAt))
          .limit(1);
        if (!c?.given || c.withdrawnAt) {
          skipped.push({ application_id: id, reason: "no WhatsApp consent" });
          continue;
        }
      }
      todo.push({ id, row, contact });
    }
  }
  if (opts.dryRun)
    return {
      dry_run: true,
      would_invite: todo.length,
      skipped,
      expires_in_days: days,
      channel: input.channel,
    };

  const created: {
    invite_id: string;
    application_id: string;
    channel: string;
    sent: boolean;
    link: string | null;
  }[] = [];
  const expiresAt = new Date(Date.now() + days * 86_400_000);
  for (const t of todo) {
    const token = newToken();
    const [inv] = await actor.db
      .insert(assessmentInvites)
      .values({
        workspaceId: actor.workspaceId,
        assessmentId: a.id,
        applicationId: t.id,
        candidateId: t.row.candidate_id,
        tokenHash: hashToken(token),
        tokenEnc: encField(token, `assessment_invite_token:${t.id}`),
        channel: input.channel,
        expiresAt,
        extraTimePct: input.extra_time_pct,
        invitedBy: actor.userId,
        sentAt: new Date(),
      })
      .onConflictDoNothing({
        target: [assessmentInvites.assessmentId, assessmentInvites.applicationId],
        where: sql`status in ('sent','started','completed')`,
      })
      .returning();
    if (!inv) {
      // a parallel request created the invite first: report that one, never a second
      const [existing] = await actor.db
        .select({ id: assessmentInvites.id })
        .from(assessmentInvites)
        .where(
          and(
            eq(assessmentInvites.assessmentId, a.id),
            eq(assessmentInvites.applicationId, t.id),
            inArray(assessmentInvites.status, ["sent", "started", "completed"]),
          ),
        );
      skipped.push({
        application_id: t.id,
        reason: "already has an open invite",
        ...(existing ? { invite_id: existing.id } : {}),
      });
      continue;
    }
    let sent = false;
    if (input.channel !== "link" && t.contact) {
      try {
        const first = String(t.row.full_name).split(/\s+/)[0] || "there";
        const m = messageFor(a, job?.title ?? null, first, testLink(token), input.channel, days);
        const r = await sendCandidateMessage({
          workspaceId: actor.workspaceId,
          candidateId: t.row.candidate_id,
          channel: input.channel,
          to: t.contact,
          template: "assessment_invite",
          ...m,
        });
        sent = r.sent;
      } catch {
        sent = false;
      }
    }
    created.push({
      invite_id: inv.id,
      application_id: t.id,
      channel: input.channel,
      sent,
      link: input.channel === "link" ? testLink(token) : null,
    });
    await fire(actor, "assessment.invited", {
      assessment_id: a.id,
      application_id: t.id,
      invite_id: inv.id,
      channel: input.channel,
    });
  }
  await audit(actor, "assessment.invited", "assessment", a.id, undefined, {
    count: created.length,
    channel: input.channel,
    skipped: skipped.length,
  });
  return {
    dry_run: false,
    invited: created.length,
    skipped,
    expires_at: expiresAt.toISOString(),
    invites: created,
  };
}

export async function listInvites(actor: Actor, assessmentId: string) {
  const a = await loadAssessment(actor, assessmentId);
  const scope = applicationScope(actor, "ap");
  const rows = await actor.db.execute<Record<string, any>>(sql`
    select i.id, i.application_id, i.channel, i.status, i.expires_at, i.extra_time_pct, i.sent_at, i.reminder_count, i.last_reminder_at,
      c.full_name, r.percent, r.passed
    from assessment_invites i
    join applications ap on ap.id = i.application_id
    join candidates c on c.id = i.candidate_id
    left join assessment_attempts t on t.invite_id = i.id
    left join assessment_results r on r.attempt_id = t.id
    where i.assessment_id = ${a.id} ${scope ? sql`and ${scope}` : sql``}
    order by i.created_at desc limit 500`);
  const blind = await blindedApplications(
    actor.db,
    actor,
    [...rows].map((r) => r.application_id as string),
  );
  return [...rows].map((r) => ({
    id: r.id,
    application_id: r.application_id,
    candidate: blind.has(r.application_id) ? aliasOf(r.application_id) : r.full_name,
    blinded: blind.has(r.application_id),
    channel: r.channel,
    status:
      new Date(r.expires_at) < new Date() && ["sent", "started"].includes(r.status)
        ? "expired"
        : r.status,
    expires_at: new Date(r.expires_at).toISOString(),
    extra_time_pct: r.extra_time_pct,
    reminders: r.reminder_count,
    percent: r.percent == null ? null : Number(r.percent),
    passed: r.passed,
  }));
}

async function loadInvite(actor: Actor, id: string) {
  need(actor, "assessments.manage");
  const [i] = await actor.db
    .select()
    .from(assessmentInvites)
    .where(
      and(
        eq(assessmentInvites.id, uuidOr404(id, "invite")),
        eq(assessmentInvites.workspaceId, actor.workspaceId),
      ),
    );
  if (!i) throw E.notFound("No such invite");
  await loadAssessment(actor, i.assessmentId, "assessments.manage");
  return i;
}

export async function revokeInvite(actor: Actor, id: string) {
  const i = await loadInvite(actor, id);
  if (i.status === "completed") throw E.conflict("This test is already finished");
  await actor.db
    .update(assessmentInvites)
    .set({ status: "revoked" })
    .where(eq(assessmentInvites.id, i.id));
  await audit(actor, "assessment.invite_revoked", "assessment_invite", i.id);
  return { id: i.id, status: "revoked" };
}

/** Sends the same link again (reminders and "I lost the link"). */
export async function resendInvite(actor: Actor, id: string, opts: { dryRun?: boolean } = {}) {
  const i = await loadInvite(actor, id);
  if (!["sent", "started"].includes(i.status))
    throw E.conflict("Only an open invite can be sent again");
  if (opts.dryRun) return { dry_run: true, would: "send the invite again" };
  return await sendReminderFor(actor.db, i, actor);
}

async function sendReminderFor(
  db: Actor["db"],
  i: typeof assessmentInvites.$inferSelect,
  actor?: Actor,
) {
  const [a] = await db.select().from(assessments).where(eq(assessments.id, i.assessmentId));
  const [c] = await db.select().from(candidates).where(eq(candidates.id, i.candidateId));
  const [job] = a.jobId
    ? await db.select({ title: jobs.title }).from(jobs).where(eq(jobs.id, a.jobId))
    : [];
  if (!a || !c) return { sent: false, link: null as string | null };
  // The same link again: a person who already started must keep working in the tab they have open.
  let token = decField(i.tokenEnc, `assessment_invite_token:${i.applicationId}`);
  if (!token || hashToken(token) !== i.tokenHash) {
    token = newToken();
    await db
      .update(assessmentInvites)
      .set({
        tokenHash: hashToken(token),
        tokenEnc: encField(token, `assessment_invite_token:${i.applicationId}`),
      })
      .where(eq(assessmentInvites.id, i.id));
  }
  await db
    .update(assessmentInvites)
    .set({
      reminderCount: sql`${assessmentInvites.reminderCount} + 1`,
      lastReminderAt: new Date(),
    })
    .where(eq(assessmentInvites.id, i.id));
  let sent = false;
  if (i.channel !== "link") {
    const to = decField(
      i.channel === "email" ? c.emailEnc : c.phoneEnc,
      aadCandidate(c.id, i.channel === "email" ? "email" : "phone"),
    );
    if (to) {
      const days = Math.max(1, Math.ceil((i.expiresAt.getTime() - Date.now()) / 86_400_000));
      const m = messageFor(
        a,
        job?.title ?? null,
        c.fullName.split(/\s+/)[0] || "there",
        testLink(token),
        i.channel as "email",
        days,
      );
      try {
        sent = (
          await sendCandidateMessage({
            workspaceId: c.workspaceId,
            candidateId: c.id,
            channel: i.channel as "email",
            to,
            template: "assessment_reminder",
            ...m,
          })
        ).sent;
      } catch {
        sent = false;
      }
    }
  }
  if (actor) await audit(actor, "assessment.invite_resent", "assessment_invite", i.id);
  return { sent, link: i.channel === "link" ? testLink(token) : null };
}

/** Queue job: remind people who have not finished (at most 2 reminders, a day apart, never in the last hour) and expire old invites. */
export async function runReminders(db: Actor["db"], now = new Date()) {
  await db
    .update(assessmentInvites)
    .set({ status: "expired" })
    .where(
      and(
        inArray(assessmentInvites.status, ["sent", "started"]),
        lt(assessmentInvites.expiresAt, now),
      ),
    );
  const due = await db.execute<{ id: string }>(sql`
    select i.id from assessment_invites i join assessments a on a.id = i.assessment_id
    where i.status in ('sent','started') and i.reminder_count < 2 and i.channel <> 'link'
      and a.status = 'published'
      and coalesce(i.last_reminder_at, i.sent_at, i.created_at) < ${new Date(now.getTime() - 86_400_000)}
      and i.expires_at > ${new Date(now.getTime() + 3_600_000)} limit 200`);
  let sent = 0;
  for (const d of due) {
    const [i] = await db.select().from(assessmentInvites).where(eq(assessmentInvites.id, d.id));
    if (i && (await sendReminderFor(db, i)).sent) sent++;
  }
  return { expired_checked: true, reminders_due: [...due].length, reminders_sent: sent };
}

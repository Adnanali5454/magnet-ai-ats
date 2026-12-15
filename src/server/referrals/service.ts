/**
 * Referral portal (plan 7.13): employees refer people, track the status in plain words, and see the bonus rules. The referrer is a signed-in
 * employee (Microsoft Entra / HRIS identity). They see only their own referrals and only a coarse status: never scores, notes or reasons.
 * The referrer confirms the person agreed to be contacted; that confirmation is stored with the consent text version.
 */
import { parseIn } from "../offers/parse";
import { and, desc, eq, inArray, or } from "drizzle-orm";
import { z } from "zod";
import { applications, candidates, jobStages, jobs, referrals, users } from "../db/schema";
import { E, audit, fire, isUniqueViolation, need, uuidOr404, type Actor } from "../ats/ctx";
import { blindIndex, canonicalEmail } from "../ats/pii";
import { blindedApplications, aliasOf } from "../screening/blind";
import { submitApplication } from "../intake/ingest";
import { sendCandidateMessage } from "../messaging/candidate-message";
import { appUrl } from "../env";
import { getSetting, setSetting } from "../services/settings";
import {
  REFERRAL_CONSENT_TEXT,
  REFERRAL_CONSENT_VERSION,
  REFERRAL_STATUS_LABELS,
} from "@/lib/offers";
import type { Db } from "../db/client";

export const ReferralInput = z.object({
  job_id: z.string().uuid(),
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().toLowerCase().email().max(200),
  phone: z.string().trim().min(6).max(30).optional(),
  relationship: z.string().trim().max(80).optional(),
  note: z.string().trim().max(1000).optional(),
  /** the referrer confirms the person agreed to share their details */
  consent: z.literal(true, { message: "Please confirm the person agreed to be contacted" }),
});

export const RulesInput = z.object({
  intro: z
    .string()
    .trim()
    .max(600)
    .default(
      "Know someone great? Refer them. We read every referral and tell you how it is going.",
    ),
  rules: z
    .array(
      z.object({
        label: z.string().trim().min(2).max(80),
        amount: z.number().min(0).max(10_000_000).nullable().default(null),
        currency: z.string().length(3).default("INR"),
        condition: z.string().trim().min(2).max(200),
      }),
    )
    .max(10)
    .default([]),
});
export type RulesT = z.infer<typeof RulesInput>;
const RULES_KEY = "referrals.rules";
export const DEFAULT_RULES: RulesT = RulesInput.parse({
  rules: [
    {
      label: "Standard referral bonus",
      amount: null,
      condition: "Paid after the person you referred completes 90 days. HR confirms the amount.",
    },
  ],
});

export async function getRules(db: Db, workspaceId: string): Promise<RulesT> {
  const raw = await getSetting(db, workspaceId, RULES_KEY);
  if (!raw) return DEFAULT_RULES;
  try {
    const p = RulesInput.safeParse(JSON.parse(raw));
    if (p.success) return p.data;
  } catch {
    /* default */
  }
  return DEFAULT_RULES;
}

export async function saveRules(
  actor: Actor,
  input: z.input<typeof RulesInput>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "settings.manage");
  const next = parseIn(RulesInput, input);
  if (opts.dryRun)
    return { dry_run: true, would: "Save the referral bonus rules", rules: next.rules.length };
  const before = await getRules(actor.db, actor.workspaceId);
  await setSetting(actor.db, actor.workspaceId, RULES_KEY, JSON.stringify(next), {
    userId: actor.userId ?? undefined,
  });
  await audit(
    actor,
    "referral.rules_changed",
    "settings",
    RULES_KEY,
    { rules: before.rules.length },
    { rules: next.rules.length },
  );
  return next;
}

/** `staff` sees that a referral was parked as a duplicate; the referrer never does (it would confirm that the person is already known). */
function statusOf(
  r: { isDuplicate: boolean },
  a: { status: string; stageKind: string | null } | null,
  staff = false,
): { key: string; label: string } {
  if (r.isDuplicate && !a && staff)
    return { key: "duplicate", label: REFERRAL_STATUS_LABELS.duplicate };
  if (!a) return { key: "received", label: REFERRAL_STATUS_LABELS.received };
  let key = "in_review";
  if (a.status === "hired" || a.stageKind === "hired") key = "hired";
  else if (a.status === "rejected") key = "closed";
  else if (a.status === "withdrawn") key = "withdrawn";
  else if (a.stageKind === "offer") key = "offer";
  else if (a.stageKind === "applied") key = "received";
  return { key, label: REFERRAL_STATUS_LABELS[key] };
}

export async function openJobsForReferral(actor: Actor) {
  need(actor, "referrals.submit");
  const rows = await actor.db
    .select({ id: jobs.id, title: jobs.title, team: jobs.team, locations: jobs.locations })
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, actor.workspaceId),
        eq(jobs.status, "open"),
        eq(jobs.careersVisible, true),
        eq(jobs.isTemplate, false),
      ),
    )
    .orderBy(jobs.title);
  return {
    jobs: rows.map((j) => ({
      id: j.id,
      title: j.title,
      team: j.team,
      locations: j.locations as string[],
    })),
  };
}

export async function submitReferral(
  actor: Actor,
  input: z.input<typeof ReferralInput>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "referrals.submit");
  if (!actor.userId) throw E.forbidden("Sign in as an employee to refer someone");
  const p = ReferralInput.safeParse(input);
  if (!p.success) throw E.invalid(p.error.issues[0]?.message ?? "Please check the form");
  const f = p.data;
  const [job] = await actor.db
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.id, f.job_id),
        eq(jobs.workspaceId, actor.workspaceId),
        eq(jobs.status, "open"),
        eq(jobs.careersVisible, true),
      ),
    );
  if (!job) throw E.notFound("That job is not open for referrals");
  // every address the referrer is known by: a plus tag or dots must not turn a self-referral into a "different" person
  const canon = canonicalEmail(f.email);
  const referrerIdentities = new Set([canonicalEmail(actor.email)]);
  if (referrerIdentities.has(canon)) throw E.invalid("You cannot refer yourself");
  if (opts.dryRun)
    return {
      dry_run: true,
      would: `Record a referral of ${f.name} for ${job.title} and tell them by email`,
      consent_text: REFERRAL_CONSENT_TEXT,
    };
  const emailIdx = blindIndex("email", canon);
  const answer = (id: string) => ({
    id,
    // the same answer whether or not the person was already known: a referrer learns nothing about other applicants
    status: statusOf({ isDuplicate: false }, null).label,
    message: "Thank you. We will keep you updated here.",
  });
  const park = async (reason: string) => {
    const row = await insertReferral({ isDuplicate: true, applicationId: null, candidateId: null });
    await audit(actor, "referral.parked", "referral", row.id, undefined, {
      job_id: job.id,
      reason,
    });
    await fire(actor, "referral.created", {
      referral_id: row.id,
      job_id: job.id,
      application_id: null,
      candidate_id: null,
      duplicate: true,
    });
    return answer(row.id);
  };
  const insertReferral = async (v: {
    isDuplicate: boolean;
    applicationId: string | null;
    candidateId: string | null;
  }) => {
    const [row] = await actor.db
      .insert(referrals)
      .values({
        workspaceId: actor.workspaceId,
        referrerId: actor.userId!,
        candidateId: v.candidateId,
        applicationId: v.applicationId,
        jobId: job.id,
        referredName: f.name,
        relationship: f.relationship ?? null,
        note: f.note ?? null,
        consentConfirmed: true,
        consentTextVersion: REFERRAL_CONSENT_VERSION,
        isDuplicate: v.isDuplicate,
        referredEmailIdx: emailIdx,
      })
      .returning();
    return row;
  };
  // Already referred for this job? The same employee asking twice gets their first answer back; another employee's claim is parked.
  const [prior] = await actor.db
    .select({ id: referrals.id, referrerId: referrals.referrerId })
    .from(referrals)
    .where(
      and(
        eq(referrals.workspaceId, actor.workspaceId),
        eq(referrals.jobId, job.id),
        eq(referrals.referredEmailIdx, emailIdx),
        eq(referrals.isDuplicate, false),
      ),
    );
  if (prior) return prior.referrerId === actor.userId ? answer(prior.id) : park("already_referred");
  // Already in Magnet? A person who applied, or is known by the same address, is never attached to a referral: no bonus and no status.
  const known = await actor.db
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, actor.workspaceId),
        or(
          eq(candidates.emailIdx, emailIdx),
          eq(candidates.emailIdx, blindIndex("email", f.email)),
        ),
      ),
    );
  if (known.length) return park("already_known");
  const sub = await submitApplication({
    workspaceId: actor.workspaceId,
    sourceKey: "referral",
    jobId: job.id,
    fields: { fullName: f.name, email: f.email, phone: f.phone },
    coverNote: f.note ? `Referred by an employee: ${f.note}` : "Referred by an employee",
    consent: { given: true, channel: "referral", textVersion: REFERRAL_CONSENT_VERSION },
    idempotencyKey: `referral:${actor.userId}:${job.id}:${canon}`,
    processNow: true,
  });
  if (!sub.ok) throw E.invalid(sub.error);
  // the pipeline matched an existing person after all (phone, LinkedIn or name): park it, do not attach to their application
  if (sub.duplicate || !sub.applicationId) return park("duplicate_found");
  let row: typeof referrals.$inferSelect;
  try {
    row = await insertReferral({
      isDuplicate: false,
      applicationId: sub.applicationId,
      candidateId: sub.candidateId,
    });
  } catch (e) {
    // a race with another referral of the same person or application: the unique indexes decide, the loser is parked
    if (isUniqueViolation(e)) return park("race");
    throw e;
  }
  try {
    await sendCandidateMessage({
      workspaceId: actor.workspaceId,
      candidateId: sub.candidateId,
      channel: "email",
      to: f.email,
      template: "referral_invite",
      subject: `${actor.name} suggested you for ${job.title}`,
      body: [
        `Hello ${f.name.split(" ")[0]},`,
        "",
        `${actor.name} at our company suggested you for the ${job.title} role and shared your name and contact details with our hiring team.`,
        `You can follow your application, upload documents and message us at ${appUrl()}/me (we send a sign-in link, no password).`,
        "If you do not want this, reply to this email and we will remove your details.",
      ].join("\n"),
    });
  } catch {
    /* the referral is saved; the email is a courtesy */
  }
  await audit(actor, "referral.created", "referral", row.id, undefined, {
    job_id: job.id,
    application_id: sub.applicationId,
    duplicate: false,
  });
  await fire(actor, "referral.created", {
    referral_id: row.id,
    job_id: job.id,
    application_id: sub.applicationId,
    candidate_id: sub.candidateId,
  });
  return answer(row.id);
}

async function appInfo(db: Db, appIds: string[]) {
  if (!appIds.length) return new Map<string, { status: string; stageKind: string | null }>();
  const rows = await db
    .select({ id: applications.id, status: applications.status, stageKind: jobStages.kind })
    .from(applications)
    .leftJoin(jobStages, eq(jobStages.id, applications.stageId))
    .where(inArray(applications.id, appIds));
  return new Map(rows.map((r) => [r.id, { status: r.status, stageKind: r.stageKind }]));
}

/** Bonus becomes "eligible" by itself when the person is hired; HR marks it paid. */
async function syncBonus(
  db: Db,
  rows: (typeof referrals.$inferSelect)[],
  info: Map<string, { status: string }>,
) {
  for (const r of rows) {
    if (
      r.bonusStatus === "pending" &&
      r.applicationId &&
      info.get(r.applicationId)?.status === "hired"
    ) {
      await db
        .update(referrals)
        .set({ bonusStatus: "eligible" })
        .where(and(eq(referrals.id, r.id), eq(referrals.bonusStatus, "pending")));
      r.bonusStatus = "eligible";
    }
  }
}

export async function myReferrals(actor: Actor) {
  need(actor, "referrals.submit");
  const rows = await actor.db
    .select()
    .from(referrals)
    .where(
      and(
        eq(referrals.workspaceId, actor.workspaceId),
        eq(referrals.referrerId, actor.userId ?? ""),
      ),
    )
    .orderBy(desc(referrals.createdAt));
  const info = await appInfo(
    actor.db,
    rows.map((r) => r.applicationId).filter((x): x is string => !!x),
  );
  await syncBonus(actor.db, rows, info);
  const jobRows = rows.length
    ? await actor.db
        .select({ id: jobs.id, title: jobs.title })
        .from(jobs)
        .where(
          inArray(jobs.id, [...new Set(rows.map((r) => r.jobId).filter((x): x is string => !!x))]),
        )
    : [];
  const title = new Map(jobRows.map((j) => [j.id, j.title]));
  return {
    rules: await getRules(actor.db, actor.workspaceId),
    consent_text: REFERRAL_CONSENT_TEXT,
    referrals: rows.map((r) => {
      const st = statusOf(r, r.applicationId ? (info.get(r.applicationId) ?? null) : null);
      return {
        id: r.id,
        name: r.referredName,
        job_title: r.jobId ? (title.get(r.jobId) ?? "") : "",
        status: st.key,
        status_label: st.label,
        bonus_status: r.bonusStatus,
        bonus_note: r.bonusNote,
        created_at: r.createdAt.toISOString(),
      };
    }),
  };
}

export const BonusInput = z.object({
  bonus_status: z.enum(["pending", "eligible", "paid", "not_eligible"]),
  note: z.string().trim().max(300).optional(),
});

/** HR and recruiters: every referral, with the bonus state. Names follow blind mode. */
export async function allReferrals(actor: Actor, f: { status?: string; limit?: number } = {}) {
  need(actor, "referrals.manage");
  const rows = await actor.db
    .select()
    .from(referrals)
    .where(eq(referrals.workspaceId, actor.workspaceId))
    .orderBy(desc(referrals.createdAt))
    .limit(Math.min(f.limit ?? 100, 500));
  const info = await appInfo(
    actor.db,
    rows.map((r) => r.applicationId).filter((x): x is string => !!x),
  );
  await syncBonus(actor.db, rows, info);
  const blind = await blindedApplications(
    actor.db,
    actor,
    rows.map((r) => r.applicationId).filter((x): x is string => !!x),
  );
  const people = rows.length
    ? await actor.db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(inArray(users.id, [...new Set(rows.map((r) => r.referrerId))]))
    : [];
  const who = new Map(people.map((u) => [u.id, u.name]));
  const jobRows = rows.length
    ? await actor.db
        .select({ id: jobs.id, title: jobs.title })
        .from(jobs)
        .where(
          inArray(jobs.id, [...new Set(rows.map((r) => r.jobId).filter((x): x is string => !!x))]),
        )
    : [];
  const title = new Map(jobRows.map((j) => [j.id, j.title]));
  const out = rows.map((r) => {
    const st = statusOf(r, r.applicationId ? (info.get(r.applicationId) ?? null) : null, true);
    return {
      id: r.id,
      referrer: who.get(r.referrerId) ?? "",
      name:
        r.applicationId && blind.has(r.applicationId) ? aliasOf(r.applicationId) : r.referredName,
      application_id: r.applicationId,
      job_title: r.jobId ? (title.get(r.jobId) ?? "") : "",
      status: st.key,
      status_label: st.label,
      duplicate: r.isDuplicate,
      bonus_status: r.bonusStatus,
      bonus_note: r.bonusNote,
      created_at: r.createdAt.toISOString(),
    };
  });
  return { referrals: f.status ? out.filter((r) => r.status === f.status) : out };
}

export async function setBonus(
  actor: Actor,
  id: string,
  input: z.input<typeof BonusInput>,
  opts: { dryRun?: boolean; human?: boolean } = {},
) {
  need(actor, "referrals.manage");
  const p = parseIn(BonusInput, input);
  // money leaves the company on "paid": a person in the web app records it, never an API key or an agent
  if (p.bonus_status === "paid" && !opts.human && !opts.dryRun)
    throw E.forbidden(
      "Marking a bonus as paid needs a person in the Magnet web app. An API key or agent cannot do it.",
    );
  const [r] = await actor.db
    .select()
    .from(referrals)
    .where(
      and(
        eq(referrals.id, uuidOr404(id, "referral")),
        eq(referrals.workspaceId, actor.workspaceId),
      ),
    );
  if (!r) throw E.notFound("No such referral");
  if (r.referrerId === actor.userId)
    throw E.forbidden("You cannot change the bonus of a referral you made yourself");
  if (r.isDuplicate && p.bonus_status !== "not_eligible" && p.bonus_status !== "pending")
    throw E.conflict("This referral was parked as a duplicate and carries no bonus");
  if (opts.dryRun)
    return {
      dry_run: true,
      would: `Mark the bonus of this referral as ${p.bonus_status}`,
      requires_web_session: p.bonus_status === "paid" && !opts.human,
    };
  const [row] = await actor.db
    .update(referrals)
    .set({ bonusStatus: p.bonus_status, bonusNote: p.note ?? null, bonusUpdatedBy: actor.userId })
    .where(eq(referrals.id, r.id))
    .returning();
  await audit(
    actor,
    "referral.bonus_changed",
    "referral",
    r.id,
    { bonus: r.bonusStatus },
    { bonus: row.bonusStatus },
  );
  await fire(actor, "referral.status_changed", {
    referral_id: r.id,
    bonus_status: row.bonusStatus,
  });
  return { id: row.id, bonus_status: row.bonusStatus, bonus_note: row.bonusNote };
}

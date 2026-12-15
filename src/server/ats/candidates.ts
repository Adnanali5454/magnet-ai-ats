/** Candidates: one row per person, identities with blind indexes, files, profile versions, consent, duplicates, list and search. */
import { createHash } from "node:crypto";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import {
  applications,
  candidateFiles,
  candidateIdentities,
  candidateProfiles,
  candidateTags,
  candidates,
  consents,
  jobStages,
  jobs,
  poolMembers,
  sources,
  talentPools,
  tags,
  tasks,
  applicationEvents,
  applicationScores,
} from "../db/schema";
import { uuidv7 } from "../db/id";
import { decodeCursor, encodeCursor } from "../rest/limits";
import {
  aliasOf,
  blindedCandidates,
  maskCandidateOutput,
  maskCard,
  maskIdentityRows,
  notBlindedSql,
} from "../screening/blind";
import { applicationScope, candidateScope, canComp, canContact, isInternal } from "./access";
import { addApplication } from "./applications";
import { loadJob } from "./jobs";
import { addTag } from "./crm";
import { E, audit, patchOf, fire, has, need, uuidOr404, type Actor } from "./ctx";
import { aadCandidate, aadIdentity, blindIndex, decField, encField, normalizeEmail } from "./pii";
import { notifyCandidateChanged } from "../search/embed";

export const CandidateInput = z.object({
  fullName: z.string().min(2).max(160),
  email: z.string().email().max(200).optional(),
  phone: z.string().min(6).max(30).optional(),
  links: z
    .array(z.object({ label: z.string().max(30).optional(), url: z.string().max(300) }))
    .max(10)
    .optional(),
  headline: z.string().max(200).optional(),
  currentCompany: z.string().max(160).optional(),
  currentTitle: z.string().max(160).optional(),
  city: z.string().max(80).optional(),
  totalExperienceMonths: z.number().int().min(0).max(900).optional(),
  noticePeriodDays: z.number().int().min(0).max(365).optional(),
  skills: z.array(z.string().max(60)).max(60).default([]),
  currentCtc: z.number().min(0).optional(),
  expectedCtc: z.number().min(0).optional(),
  sourceKey: z.string().max(40).optional(),
  consent: z
    .object({
      purpose: z.string().default("processing"),
      given: z.boolean().default(true),
      channel: z.string().default("manual"),
      textVersion: z.string().optional(),
    })
    .optional(),
  jobId: z.string().uuid().optional(),
  tags: z.array(z.string().max(40)).max(20).optional(),
  /** create anyway when the email or phone already exists (staff only; the default is a duplicate error) */
  allowDuplicate: z.boolean().default(false),
});
export type CandidateInput = z.input<typeof CandidateInput>;
export const CandidatePatch = patchOf(
  CandidateInput.omit({
    jobId: true,
    consent: true,
    tags: true,
    allowDuplicate: true,
    sourceKey: true,
    links: true,
  }),
).extend({
  status: z.enum(["active", "archived", "do_not_contact"]).optional(),
  ownerId: z.string().uuid().nullable().optional(),
});

export const searchTextOf = (c: {
  fullName: string;
  headline?: string | null;
  currentCompany?: string | null;
  currentTitle?: string | null;
  city?: string | null;
  skills?: unknown;
}) =>
  [
    c.fullName,
    c.headline,
    c.currentCompany,
    c.currentTitle,
    c.city,
    ...((c.skills as string[]) ?? []),
  ]
    .filter(Boolean)
    .join(" ")
    .slice(0, 4000);

type Row = typeof candidates.$inferSelect;

/** The only place a candidate row becomes API output: applies the role's field rules. */
export function shape(actor: Actor, c: Row, opts: { reveal?: boolean } = {}) {
  const internal = isInternal(actor);
  const contact = canContact(actor) && opts.reveal;
  const comp = canComp(actor) && opts.reveal;
  return {
    id: c.id,
    full_name: c.fullName,
    headline: c.headline,
    current_company: c.currentCompany,
    current_title: c.currentTitle,
    city: c.city,
    total_experience_months: c.totalExperienceMonths,
    skills: c.skills as string[],
    status: c.status,
    ...(internal
      ? {
          notice_period_days: c.noticePeriodDays,
          source_id: c.sourceId,
          owner_id: c.ownerId,
          last_activity_at: c.lastActivityAt?.toISOString() ?? null,
        }
      : {}),
    ...(contact
      ? {
          email: decField(c.emailEnc, aadCandidate(c.id, "email")),
          phone: decField(c.phoneEnc, aadCandidate(c.id, "phone")),
        }
      : {}),
    ...(comp
      ? {
          current_ctc: num(decField(c.currentCtcEnc, aadCandidate(c.id, "current_ctc"))),
          expected_ctc: num(decField(c.expectedCtcEnc, aadCandidate(c.id, "expected_ctc"))),
        }
      : {}),
    created_at: c.createdAt.toISOString(),
  };
}
const num = (v: string | null) => (v == null ? null : Number(v));

async function sourceIdOf(actor: Actor, key?: string) {
  if (!key) return null;
  const [s] = await actor.db
    .select()
    .from(sources)
    .where(and(eq(sources.workspaceId, actor.workspaceId), eq(sources.key, key)));
  if (!s) throw E.invalid(`Unknown source: ${key}`);
  return s.id;
}

/** Exact matches on email or phone through the blind index. Out-of-scope candidates are reported without their id. */
export async function findDuplicates(
  actor: Actor,
  id: { email?: string | null; phone?: string | null },
  excludeId?: string,
) {
  const idx: { kind: "email" | "phone"; v: string }[] = [];
  if (id.email) idx.push({ kind: "email", v: blindIndex("email", id.email) });
  if (id.phone) idx.push({ kind: "phone", v: blindIndex("phone", id.phone) });
  if (!idx.length) return [];
  const rows = await actor.db
    .select({ candidateId: candidateIdentities.candidateId, kind: candidateIdentities.kind })
    .from(candidateIdentities)
    .where(
      and(
        eq(candidateIdentities.workspaceId, actor.workspaceId),
        sql`(${sql.join(
          idx.map(
            (i) =>
              sql`(${candidateIdentities.kind} = ${i.kind} and ${candidateIdentities.valueIdx} = ${i.v})`,
          ),
          sql` or `,
        )})`,
      ),
    );
  let ids = [...new Set(rows.map((r) => r.candidateId))].filter((x) => x !== excludeId);
  if (!ids.length) return [];
  // merged-away records keep leftover identity rows; they are not duplicates any more
  const merged = await actor.db
    .select({ id: candidates.id })
    .from(candidates)
    .where(and(inArray(candidates.id, ids), eq(candidates.status, "merged")));
  const gone = new Set(merged.map((m) => m.id));
  ids = ids.filter((x) => !gone.has(x));
  if (!ids.length) return [];
  const visible = await actor.db
    .select({ id: candidates.id, fullName: candidates.fullName })
    .from(candidates)
    .where(
      and(inArray(candidates.id, ids), sql`${candidateScope(actor, "candidates") ?? sql`true`}`),
    );
  const vis = new Map(visible.map((v) => [v.id, v.fullName]));
  return maskIdentityRows(
    actor.db,
    actor,
    ids.map((cid) => ({
      candidate_id: vis.has(cid) ? cid : null,
      full_name: vis.get(cid) ?? null,
      matched_on: [...new Set(rows.filter((r) => r.candidateId === cid).map((r) => r.kind))],
    })),
    (r) => ({ candidateId: r.candidate_id }),
    (r, alias) => ({ ...r, full_name: alias }),
  );
}

export async function createCandidate(actor: Actor, raw: CandidateInput) {
  if (!has(actor, "magnet_admin", "recruiter", "coordinator", "agency")) throw E.forbidden();
  need(actor, "candidates.write");
  const input = CandidateInput.parse(raw);
  if (!input.email && !input.phone) throw E.invalid("Add an email or a phone number");
  const dups = await findDuplicates(actor, input);
  if (dups.length && !(input.allowDuplicate && !has(actor, "agency")))
    throw Object.assign(E.conflict("This person may already be in Magnet"), {
      details: { duplicates: dups },
    });
  if (input.jobId) {
    // check the job first so a refused submission does not leave a half created candidate behind
    const job = await loadJob(actor, input.jobId);
    if (["closed", "archived"].includes(job.status) || job.isTemplate)
      throw E.conflict("This job is not taking candidates");
    if (has(actor, "agency") && !has(actor, "magnet_admin", "recruiter") && job.status !== "open")
      throw E.conflict("This job is not open");
  }
  const id = uuidv7();
  const sourceId = await sourceIdOf(
    actor,
    input.sourceKey ?? (has(actor, "agency") ? "agency" : "manual"),
  );
  const now = new Date();
  const email = input.email ? normalizeEmail(input.email) : null;
  const identities: (typeof candidateIdentities.$inferInsert)[] = [];
  const addId = (
    kind: "email" | "phone" | "link",
    value: string,
    label: string | null,
    primary: boolean,
  ) => {
    const iid = uuidv7();
    identities.push({
      id: iid,
      workspaceId: actor.workspaceId,
      candidateId: id,
      kind,
      label,
      valueEnc: encField(value, aadIdentity(iid))!,
      valueIdx: blindIndex(kind, value),
      isPrimary: primary,
    });
  };
  if (email) addId("email", email, "primary", true);
  if (input.phone) addId("phone", input.phone, "primary", true);
  for (const l of input.links ?? []) addId("link", l.url, l.label ?? "link", false);
  await actor.db.transaction(async (tx) => {
    await tx.insert(candidates).values({
      id,
      workspaceId: actor.workspaceId,
      fullName: input.fullName,
      headline: input.headline,
      currentCompany: input.currentCompany,
      currentTitle: input.currentTitle,
      city: input.city,
      totalExperienceMonths: input.totalExperienceMonths,
      noticePeriodDays: input.noticePeriodDays,
      skills: input.skills,
      currentCtcEnc: encField(input.currentCtc?.toString(), aadCandidate(id, "current_ctc")),
      expectedCtcEnc: encField(input.expectedCtc?.toString(), aadCandidate(id, "expected_ctc")),
      emailEnc: encField(email, aadCandidate(id, "email")),
      emailIdx: email ? blindIndex("email", email) : null,
      phoneEnc: encField(input.phone, aadCandidate(id, "phone")),
      phoneIdx: input.phone ? blindIndex("phone", input.phone) : null,
      sourceId,
      ownerId: has(actor, "agency") ? null : actor.userId,
      submittedBy: has(actor, "agency") ? actor.userId : null,
      searchText: searchTextOf({ ...input, skills: input.skills }),
      lastActivityAt: now,
      createdBy: actor.userId,
    });
    if (identities.length) await tx.insert(candidateIdentities).values(identities);
    if (input.consent)
      await tx.insert(consents).values({
        workspaceId: actor.workspaceId,
        candidateId: id,
        purpose: input.consent.purpose,
        channel: input.consent.channel,
        given: input.consent.given,
        givenAt: input.consent.given ? now : null,
        textVersion: input.consent.textVersion,
        source: actor.label,
      });
    await tx.insert(applicationEvents).values({
      workspaceId: actor.workspaceId,
      candidateId: id,
      type: "candidate_created",
      actorId: actor.userId,
      actorLabel: actor.label,
      data: { source: input.sourceKey ?? "manual" },
    });
  });
  await audit(actor, "candidate.created", "candidate", id, undefined, {
    full_name: input.fullName,
  });
  await fire(actor, "candidate.created", { candidate_id: id, full_name: input.fullName });
  for (const t of input.tags ?? []) await addTag(actor, id, t);
  let application: unknown = null;
  if (input.jobId)
    application = await addApplication(actor, { candidateId: id, jobId: input.jobId });
  await notifyCandidateChanged(actor.db, actor.workspaceId, id);
  return { candidate: await getCandidate(actor, id, { audit: false }), application };
}

/** Agency users have candidates.view_own instead of candidates.view; this lets either through (the scope does the rest). */
function needView(actor: Actor) {
  if (
    !has(
      actor,
      "magnet_admin",
      "recruiter",
      "hiring_manager",
      "interviewer",
      "coordinator",
      "viewer",
      "agency",
    )
  )
    throw E.forbidden();
}

export async function updateCandidate(
  actor: Actor,
  id: string,
  raw: z.input<typeof CandidatePatch>,
) {
  needView(actor);
  need(actor, "candidates.write");
  const c = await loadVisibleCandidate(actor, id);
  const p = CandidatePatch.parse(raw);
  const set: Partial<typeof candidates.$inferInsert> = {};
  if (p.fullName) set.fullName = p.fullName;
  if (p.headline !== undefined) set.headline = p.headline;
  if (p.currentCompany !== undefined) set.currentCompany = p.currentCompany;
  if (p.currentTitle !== undefined) set.currentTitle = p.currentTitle;
  if (p.city !== undefined) set.city = p.city;
  if (p.totalExperienceMonths !== undefined) set.totalExperienceMonths = p.totalExperienceMonths;
  if (p.noticePeriodDays !== undefined) set.noticePeriodDays = p.noticePeriodDays;
  if (p.skills) set.skills = p.skills;
  if (p.status) set.status = p.status;
  if (p.ownerId !== undefined) {
    if (has(actor, "agency")) throw E.forbidden();
    set.ownerId = p.ownerId;
  }
  if (p.currentCtc !== undefined)
    set.currentCtcEnc = encField(p.currentCtc.toString(), aadCandidate(c.id, "current_ctc"));
  if (p.expectedCtc !== undefined)
    set.expectedCtcEnc = encField(p.expectedCtc.toString(), aadCandidate(c.id, "expected_ctc"));
  if (p.email) {
    const email = normalizeEmail(p.email);
    set.emailEnc = encField(email, aadCandidate(c.id, "email"));
    set.emailIdx = blindIndex("email", email);
  }
  if (p.phone) {
    set.phoneEnc = encField(p.phone, aadCandidate(c.id, "phone"));
    set.phoneIdx = blindIndex("phone", p.phone);
  }
  if (!Object.keys(set).length) return getCandidate(actor, id, { audit: false });
  set.searchText = searchTextOf({ ...c, ...set } as never);
  await actor.db.transaction(async (tx) => {
    await tx.update(candidates).set(set).where(eq(candidates.id, c.id));
    for (const [kind, v] of [
      ["email", p.email ? normalizeEmail(p.email) : null],
      ["phone", p.phone ?? null],
    ] as const) {
      if (!v) continue;
      const iid = uuidv7();
      await tx
        .update(candidateIdentities)
        .set({ isPrimary: false })
        .where(and(eq(candidateIdentities.candidateId, c.id), eq(candidateIdentities.kind, kind)));
      await tx
        .insert(candidateIdentities)
        .values({
          id: iid,
          workspaceId: actor.workspaceId,
          candidateId: c.id,
          kind,
          label: "primary",
          valueEnc: encField(v, aadIdentity(iid))!,
          valueIdx: blindIndex(kind, v),
          isPrimary: true,
        })
        .onConflictDoUpdate({
          target: [
            candidateIdentities.candidateId,
            candidateIdentities.kind,
            candidateIdentities.valueIdx,
          ],
          set: { isPrimary: true },
        });
    }
  });
  await audit(
    actor,
    "candidate.updated",
    "candidate",
    c.id,
    { fields: Object.keys(p) },
    { fields: Object.keys(set) },
  );
  await notifyCandidateChanged(actor.db, actor.workspaceId, c.id);
  return getCandidate(actor, id, { audit: false });
}

export async function loadVisibleCandidate(actor: Actor, id: string) {
  needView(actor);
  const [c] = await actor.db
    .select()
    .from(candidates)
    .where(
      and(
        eq(candidates.id, uuidOr404(id, "candidate")),
        eq(candidates.workspaceId, actor.workspaceId),
        candidateScope(actor, "candidates"),
      ),
    );
  if (!c) throw E.notFound("No such candidate");
  return c;
}

export async function getCandidate(actor: Actor, id: string, opts: { audit?: boolean } = {}) {
  const c = await loadVisibleCandidate(actor, id);
  const blind = (await blindedCandidates(actor.db, actor, [c.id])).get(c.id);
  const revealContact = canContact(actor) && !blind;
  const revealComp = canComp(actor) && !blind;
  if (opts.audit !== false && (revealContact || revealComp))
    await audit(actor, "candidate.sensitive_read", "candidate", c.id, undefined, {
      fields: [revealContact && "contact", revealComp && "compensation"].filter(Boolean),
    });
  const internal = isInternal(actor);
  const appScope = applicationScope(actor, "applications");
  const [apps, tagRows, poolRows, files, consentRows, profile, ids, dupes, openTasks] =
    await Promise.all([
      actor.db
        .select({
          a: applications,
          jobTitle: jobs.title,
          jobCode: jobs.code,
          stageName: jobStages.name,
        })
        .from(applications)
        .innerJoin(jobs, eq(jobs.id, applications.jobId))
        .leftJoin(jobStages, eq(jobStages.id, applications.stageId))
        .where(and(eq(applications.candidateId, c.id), appScope))
        .orderBy(desc(applications.appliedAt)),
      internal
        ? actor.db
            .select({ id: tags.id, name: tags.name, color: tags.color })
            .from(candidateTags)
            .innerJoin(tags, eq(tags.id, candidateTags.tagId))
            .where(eq(candidateTags.candidateId, c.id))
        : Promise.resolve([]),
      internal
        ? actor.db
            .select({ id: talentPools.id, name: talentPools.name })
            .from(poolMembers)
            .innerJoin(talentPools, eq(talentPools.id, poolMembers.poolId))
            .where(eq(poolMembers.candidateId, c.id))
        : Promise.resolve([]),
      actor.db
        .select({
          id: candidateFiles.id,
          kind: candidateFiles.kind,
          originalName: candidateFiles.originalName,
          mime: candidateFiles.mime,
          sizeBytes: candidateFiles.sizeBytes,
          parseStatus: candidateFiles.parseStatus,
          isCurrent: candidateFiles.isCurrent,
          createdAt: candidateFiles.createdAt,
        })
        .from(candidateFiles)
        .where(eq(candidateFiles.candidateId, c.id))
        .orderBy(desc(candidateFiles.createdAt)),
      internal
        ? actor.db
            .select()
            .from(consents)
            .where(eq(consents.candidateId, c.id))
            .orderBy(desc(consents.createdAt))
        : Promise.resolve([]),
      actor.db
        .select()
        .from(candidateProfiles)
        .where(and(eq(candidateProfiles.candidateId, c.id), eq(candidateProfiles.isCurrent, true)))
        .limit(1),
      revealContact
        ? actor.db
            .select()
            .from(candidateIdentities)
            .where(eq(candidateIdentities.candidateId, c.id))
        : Promise.resolve([]),
      revealContact && internal
        ? findDuplicates(
            actor,
            {
              email: decField(c.emailEnc, aadCandidate(c.id, "email")),
              phone: decField(c.phoneEnc, aadCandidate(c.id, "phone")),
            },
            c.id,
          )
        : Promise.resolve([]),
      internal
        ? actor.db
            .select({ n: sql<number>`count(*)::int` })
            .from(tasks)
            .where(and(eq(tasks.candidateId, c.id), eq(tasks.status, "open")))
        : Promise.resolve([{ n: 0 }]),
    ]);
  const latestConsent = new Map<string, (typeof consentRows)[number]>();
  for (const r of consentRows) if (!latestConsent.has(r.purpose)) latestConsent.set(r.purpose, r);
  const sourceName =
    c.sourceId && internal
      ? ((await actor.db.select().from(sources).where(eq(sources.id, c.sourceId)))[0]?.name ?? null)
      : null;
  const result = {
    ...shape(actor, c, { reveal: !blind }),
    source_name: sourceName,
    identities: ids.map((i) => ({
      kind: i.kind,
      label: i.label,
      value: decField(i.valueEnc, aadIdentity(i.id)),
      is_primary: i.isPrimary,
    })),
    applications: apps.map(({ a, jobTitle, jobCode, stageName }) => ({
      id: a.id,
      job_id: a.jobId,
      job_title: jobTitle,
      job_code: jobCode,
      stage_id: a.stageId,
      stage_name: stageName,
      status: a.status,
      applied_at: a.appliedAt.toISOString(),
      stage_entered_at: a.stageEnteredAt.toISOString(),
      ...(internal
        ? {
            match_score: a.matchScore == null ? null : Number(a.matchScore),
            knocked_out: a.knockedOut,
          }
        : {}),
    })),
    tags: tagRows,
    pools: poolRows,
    files: files.map((f) => ({
      id: f.id,
      kind: f.kind,
      name: f.originalName,
      mime: f.mime,
      size_bytes: f.sizeBytes,
      parse_status: f.parseStatus,
      is_current: f.isCurrent,
      created_at: f.createdAt.toISOString(),
    })),
    consents: [...latestConsent.values()].map((r) => ({
      purpose: r.purpose,
      given: r.given && !r.withdrawnAt,
      given_at: r.givenAt?.toISOString() ?? null,
      withdrawn_at: r.withdrawnAt?.toISOString() ?? null,
      channel: r.channel,
      text_version: r.textVersion,
    })),
    profile: profile[0]
      ? {
          version: profile[0].version,
          origin: profile[0].origin,
          confidence: profile[0].confidence,
          data: sanitizeProfile(actor, profile[0].data),
        }
      : null,
    duplicates: dupes,
    open_tasks: openTasks[0]?.n ?? 0,
  };
  return blind ? await maskCandidateOutput(result, blind, actor) : result;
}

const PROFILE_SAFE_KEYS = new Set([
  "skills",
  "headline",
  "summary",
  "experience",
  "education",
  "certifications",
  "languages",
  "total_experience_months",
  "current_title",
  "current_company",
]);
const PROFILE_COMP_KEYS = /ctc|salary|compensation|pay|expected|current_ctc/i;
/** Parsed profile JSON can hold contact, address and pay: roles without those capabilities get a whitelist of work-relevant fields. */
export function sanitizeProfile(actor: Actor, data: unknown): unknown {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const src = data as Record<string, unknown>;
  if (!canContact(actor))
    return Object.fromEntries(Object.entries(src).filter(([k]) => PROFILE_SAFE_KEYS.has(k)));
  if (!canComp(actor))
    return Object.fromEntries(Object.entries(src).filter(([k]) => !PROFILE_COMP_KEYS.test(k)));
  return src;
}

export async function similarCandidates(actor: Actor, id: string, limit = 5) {
  const c = await loadVisibleCandidate(actor, id);
  if (!isInternal(actor)) return [];
  const skills = (c.skills as string[]).map((s) => s.toLowerCase());
  if (!skills.length) return [];
  const rows = await actor.db.execute<{
    id: string;
    full_name: string;
    headline: string | null;
    overlap: number;
  }>(sql`
    select c.id, c.full_name, c.headline,
      (select count(*)::int from jsonb_array_elements_text(c.skills) s where lower(s) in (${sql.join(
        skills.map((s) => sql`${s}`),
        sql`, `,
      )})) overlap
    from candidates c
    where c.workspace_id = ${actor.workspaceId} and c.id <> ${c.id} and c.status = 'active' and ${candidateScope(actor, "c") ?? sql`true`}
    order by overlap desc, c.id desc limit ${limit}`);
  const out = [...rows]
    .filter((r) => r.overlap > 0)
    .map((r) => ({
      id: r.id,
      full_name: r.full_name,
      headline: r.headline,
      shared_skills: r.overlap,
    }));
  return maskIdentityRows(
    actor.db,
    actor,
    out,
    (r) => ({ candidateId: r.id }),
    (r, alias) => ({ ...r, full_name: alias, headline: null }),
  );
}

export interface CandidateFilters {
  q?: string;
  job_id?: string;
  status?: string;
  tag?: string;
  pool_id?: string;
  source?: string;
  city?: string;
  skill?: string;
  min_exp_months?: number;
  max_exp_months?: number;
  owner_id?: string;
  has_application?: boolean;
  limit: number;
  cursor?: string;
}

export async function listCandidates(actor: Actor, f: CandidateFilters) {
  needView(actor);
  const where = [
    eq(candidates.workspaceId, actor.workspaceId),
    candidateScope(actor, "candidates"),
  ];
  where.push(
    f.status
      ? eq(candidates.status, f.status)
      : sql`${candidates.status} not in ('anonymised', 'merged')`,
  );
  const after = decodeCursor(f.cursor);
  if (after) where.push(lt(candidates.id, after));
  if (f.q?.trim()) {
    const q = f.q.trim().slice(0, 100);
    where.push(
      sql`(to_tsvector('simple', ${candidates.searchText}) @@ websearch_to_tsquery('simple', ${q}) or ${candidates.fullName} ilike ${"%" + q.replace(/[%_\\]/g, "") + "%"})`,
    );
  }
  if (f.q?.trim() || f.city)
    // blind mode: a name or city search must not reveal who a blinded candidate is
    where.push(notBlindedSql(actor, "candidates"));
  if (f.city) where.push(sql`lower(${candidates.city}) = ${f.city.toLowerCase()}`);
  if (f.skill)
    where.push(
      sql`(${candidates.skills} @> ${JSON.stringify([f.skill])}::jsonb or exists (select 1 from jsonb_array_elements_text(${candidates.skills}) s where lower(s) = ${f.skill.toLowerCase()}))`,
    );
  if (f.min_exp_months != null)
    where.push(sql`${candidates.totalExperienceMonths} >= ${f.min_exp_months}`);
  if (f.max_exp_months != null)
    where.push(sql`${candidates.totalExperienceMonths} <= ${f.max_exp_months}`);
  if (f.owner_id) where.push(eq(candidates.ownerId, f.owner_id));
  if (f.job_id)
    where.push(
      sql`exists (select 1 from applications a where a.candidate_id = ${candidates.id} and a.job_id = ${f.job_id})`,
    );
  if (f.tag && isInternal(actor))
    where.push(
      sql`exists (select 1 from candidate_tags ct join tags t on t.id = ct.tag_id where ct.candidate_id = ${candidates.id} and t.name = ${f.tag.toLowerCase()})`,
    );
  if (f.pool_id && isInternal(actor))
    where.push(
      sql`exists (select 1 from pool_members pm where pm.candidate_id = ${candidates.id} and pm.pool_id = ${f.pool_id})`,
    );
  if (f.source && isInternal(actor))
    where.push(
      sql`${candidates.sourceId} in (select id from sources where workspace_id = ${actor.workspaceId} and key = ${f.source})`,
    );
  if (f.has_application != null)
    where.push(
      f.has_application
        ? sql`exists (select 1 from applications a where a.candidate_id = ${candidates.id})`
        : sql`not exists (select 1 from applications a where a.candidate_id = ${candidates.id})`,
    );
  const rows = await actor.db
    .select()
    .from(candidates)
    .where(and(...where))
    .orderBy(desc(candidates.id))
    .limit(f.limit + 1);
  const page = rows.slice(0, f.limit);
  const ids = page.map((r) => r.id);
  const [tg, ac] = ids.length
    ? await Promise.all([
        isInternal(actor)
          ? actor.db
              .select({
                candidateId: candidateTags.candidateId,
                name: tags.name,
                color: tags.color,
              })
              .from(candidateTags)
              .innerJoin(tags, eq(tags.id, candidateTags.tagId))
              .where(inArray(candidateTags.candidateId, ids))
          : Promise.resolve([]),
        actor.db.execute<{ candidate_id: string; n: number }>(
          sql`select candidate_id, count(*)::int n from applications where candidate_id in (${sql.join(
            ids.map((i) => sql`${i}`),
            sql`, `,
          )}) group by candidate_id`,
        ),
      ])
    : [[], []];
  const acm = new Map([...ac].map((r) => [r.candidate_id, r.n]));
  const blindMap = await blindedCandidates(actor.db, actor, ids);
  return {
    data: page.map((c) => ({
      ...(blindMap.has(c.id)
        ? maskCard(shape(actor, c), aliasOf(blindMap.get(c.id)!.applicationId))
        : shape(actor, c)),
      tags: (tg as { candidateId: string; name: string; color: string }[])
        .filter((t) => t.candidateId === c.id)
        .map((t) => ({ name: t.name, color: t.color })),
      applications_count: acm.get(c.id) ?? 0,
    })),
    next_cursor: rows.length > f.limit ? encodeCursor(page[page.length - 1].id) : null,
  };
}

export async function setConsent(
  actor: Actor,
  id: string,
  input: { purpose: string; given: boolean; channel?: string; textVersion?: string },
) {
  const c = await loadVisibleCandidate(actor, id);
  need(actor, "candidates.write");
  const now = new Date();
  await actor.db.insert(consents).values({
    workspaceId: actor.workspaceId,
    candidateId: c.id,
    purpose: input.purpose,
    given: input.given,
    channel: input.channel ?? "manual",
    givenAt: input.given ? now : null,
    withdrawnAt: input.given ? null : now,
    textVersion: input.textVersion,
    source: actor.label,
  });
  await audit(
    actor,
    input.given ? "consent.given" : "consent.withdrawn",
    "candidate",
    c.id,
    undefined,
    { purpose: input.purpose },
  );
  return getCandidate(actor, id, { audit: false });
}

/** Register a file (metadata, hash, optional parsed text and bytes up to 8 MB). Intake adds parsing and object storage on top. */
export async function addFile(
  actor: Actor,
  id: string,
  input: {
    name: string;
    kind?: string;
    mime?: string;
    contentBase64?: string;
    parsedText?: string;
  },
) {
  const c = await loadVisibleCandidate(actor, id);
  need(actor, "candidates.write");
  const bytes = input.contentBase64 ? Buffer.from(input.contentBase64, "base64") : null;
  if (bytes && bytes.length > 8 * 1024 * 1024)
    throw E.invalid("Files up to 8 MB can be added here; bulk upload handles larger ones");
  const kind = input.kind ?? "resume";
  const [f] = await actor.db.transaction(async (tx) => {
    if (kind === "resume")
      await tx
        .update(candidateFiles)
        .set({ isCurrent: false })
        .where(and(eq(candidateFiles.candidateId, c.id), eq(candidateFiles.kind, "resume")));
    return tx
      .insert(candidateFiles)
      .values({
        workspaceId: actor.workspaceId,
        candidateId: c.id,
        kind,
        originalName: input.name,
        mime: input.mime,
        sizeBytes: bytes?.length,
        sha256: bytes ? createHash("sha256").update(bytes).digest("hex") : null,
        content: bytes,
        parsedText: input.parsedText,
        parseStatus: input.parsedText ? "parsed" : "pending",
        uploadedBy: actor.userId,
      })
      .returning();
  });
  await actor.db.insert(applicationEvents).values({
    workspaceId: actor.workspaceId,
    candidateId: c.id,
    type: "file_added",
    actorId: actor.userId,
    actorLabel: actor.label,
    data: { file_id: f.id, name: input.name, kind },
  });
  await audit(actor, "candidate.file_added", "candidate", c.id, undefined, {
    file_id: f.id,
    name: input.name,
  });
  return { id: f.id, name: f.originalName, kind: f.kind, sha256: f.sha256 };
}

export async function readFile(actor: Actor, fileId: string) {
  needView(actor);
  const [f] = await actor.db
    .select()
    .from(candidateFiles)
    .where(
      and(
        eq(candidateFiles.id, uuidOr404(fileId, "file")),
        eq(candidateFiles.workspaceId, actor.workspaceId),
      ),
    );
  if (!f) throw E.notFound("No such file");
  await loadVisibleCandidate(actor, f.candidateId); // scope check
  if ((await blindedCandidates(actor.db, actor, [f.candidateId])).size)
    throw E.forbidden(
      "Blind mode is on for this candidate. Un-blind the application to open the original file, or read the anonymised text.",
    );
  if (!canContact(actor)) throw E.forbidden("Your role cannot open candidate files");
  await audit(actor, "candidate.file_read", "candidate", f.candidateId, undefined, {
    file_id: f.id,
  });
  return f;
}

export async function addProfileVersion(
  actor: Actor,
  id: string,
  data: Record<string, unknown>,
  origin: "manual" | "parser" | "ai" = "manual",
  confidence?: number,
) {
  const c = await loadVisibleCandidate(actor, id);
  need(actor, "candidates.write");
  const [last] = await actor.db
    .select()
    .from(candidateProfiles)
    .where(eq(candidateProfiles.candidateId, c.id))
    .orderBy(desc(candidateProfiles.version))
    .limit(1);
  await actor.db
    .update(candidateProfiles)
    .set({ isCurrent: false })
    .where(eq(candidateProfiles.candidateId, c.id));
  await actor.db.insert(candidateProfiles).values({
    workspaceId: actor.workspaceId,
    candidateId: c.id,
    version: (last?.version ?? 0) + 1,
    origin,
    data,
    confidence,
    createdBy: actor.userId,
  });
  await audit(actor, "candidate.profile_version", "candidate", c.id, undefined, {
    version: (last?.version ?? 0) + 1,
    origin,
  });
  await notifyCandidateChanged(actor.db, actor.workspaceId, c.id);
}

export async function latestScores(actor: Actor, applicationId: string) {
  return actor.db
    .select()
    .from(applicationScores)
    .where(
      and(
        eq(applicationScores.applicationId, applicationId),
        eq(applicationScores.isCurrent, true),
      ),
    )
    .orderBy(desc(applicationScores.createdAt));
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Blind mode (plan 7.7): per job, hide name, photo, gender cues, college, address and contact details in lists, the pipeline, Candidate 360,
 * shortlists and compare views until a person un-blinds an application. Un-blinding is per person and per application, needs a reason,
 * and writes an audit entry. A blinded candidate shows as "Candidate 7QF2" (a stable alias made from the application id).
 * The original file stays closed while blinded; the anonymised text (redact.ts) is offered instead.
 */
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { createHash } from "node:crypto";
import type { Db } from "../db/client";
import { applications, blindReveals, jobs } from "../db/schema";
import { E, audit, fire, need, uuidOr404, type Actor } from "../ats/ctx";
import { applicationScope, isInternal } from "../ats/access";
import { loadJobFor } from "./rubric";
import { redactForScoring } from "./redact";
import { loadScoringInput, prepareText, stripCollegesSetting } from "./score";

const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export function aliasOf(applicationId: string): string {
  const h = createHash("sha256").update(`blind:${applicationId}`).digest();
  let s = "";
  for (let i = 0; i < 4; i++) s += ALPHABET[h[i] % ALPHABET.length];
  return `Candidate ${s}`;
}

/** Applications (of the given ids) that are blinded for this person: the job has blind mode on and they have not un-blinded it. */
export async function blindedApplications(
  db: Db,
  actor: { userId: string | null },
  appIds: string[],
): Promise<Set<string>> {
  if (!appIds.length) return new Set();
  const rows = await db.execute<{ id: string }>(sql`
    select ap.id from applications ap join jobs j on j.id = ap.job_id
    where j.blind_mode and ap.id in (${sql.join(
      appIds.map((i) => sql`${i}::uuid`),
      sql`, `,
    )})
      and not exists (select 1 from blind_reveals br where br.application_id = ap.id and br.user_id = ${actor.userId ?? "00000000-0000-0000-0000-000000000000"}::uuid)`);
  return new Set([...rows].map((r) => r.id));
}

/** Candidates blinded for this person: any application of theirs in a blind job that this person has not un-blinded. Value: the first such application. */
export async function blindedCandidates(
  db: Db,
  actor: { userId: string | null },
  candidateIds: string[],
): Promise<Map<string, { applicationId: string; jobId: string }>> {
  const out = new Map<string, { applicationId: string; jobId: string }>();
  if (!candidateIds.length) return out;
  const rows = await db.execute<{ candidate_id: string; id: string; job_id: string }>(sql`
    select distinct on (ap.candidate_id) ap.candidate_id, ap.id, ap.job_id from applications ap join jobs j on j.id = ap.job_id
    where j.blind_mode and ap.candidate_id in (${sql.join(
      candidateIds.map((i) => sql`${i}::uuid`),
      sql`, `,
    )})
      and not exists (select 1 from blind_reveals br where br.application_id = ap.id and br.user_id = ${actor.userId ?? "00000000-0000-0000-0000-000000000000"}::uuid)
    order by ap.candidate_id, ap.applied_at`);
  for (const r of rows) out.set(r.candidate_id, { applicationId: r.id, jobId: r.job_id });
  return out;
}

const NO_USER = "00000000-0000-0000-0000-000000000000";

/**
 * SQL condition: the candidate (alias of the candidates table) has no application that is blinded for this person. Used to keep a
 * name, city or free text search from confirming who a blinded candidate is.
 */
export function notBlindedSql(actor: { userId: string | null }, candidateAlias = "c"): SQL {
  const c = sql.raw(candidateAlias);
  return sql`not exists (select 1 from applications ba join jobs bj on bj.id = ba.job_id where ba.candidate_id = ${c}.id and bj.blind_mode
    and not exists (select 1 from blind_reveals br where br.application_id = ba.id and br.user_id = ${actor.userId ?? NO_USER}::uuid))`;
}

/**
 * THE helper for blind mode. Every output that returns a candidate's name, headline or city (search, rediscovery, MCP, Ask Magnet, reports,
 * similar candidates, pools, tasks) passes its rows through here. `get` says which candidate (and optionally which application) a row is
 * about; `mask` receives the row and the alias and returns the row without identity. A new surface that selects candidates.full_name must
 * use this or be added, with a reason, to the allowlist in tests/screening/blind-surfaces.test.ts.
 */
export async function maskIdentityRows<T>(
  db: Db,
  actor: { userId: string | null },
  rows: T[],
  get: (r: T) => { candidateId?: string | null; applicationId?: string | null },
  mask: (r: T, alias: string) => T,
): Promise<T[]> {
  if (!rows.length) return rows;
  const cids = [...new Set(rows.map((r) => get(r).candidateId).filter((x): x is string => !!x))];
  const aids = [...new Set(rows.map((r) => get(r).applicationId).filter((x): x is string => !!x))];
  const [byCand, byApp] = await Promise.all([
    blindedCandidates(db, actor, cids),
    blindedApplications(db, actor, aids),
  ]);
  return rows.map((r) => {
    const { candidateId, applicationId } = get(r);
    const info = candidateId ? byCand.get(candidateId) : undefined;
    if (applicationId && byApp.has(applicationId)) return mask(r, aliasOf(applicationId));
    if (info) return mask(r, aliasOf(applicationId ?? info.applicationId));
    return r;
  });
}

/** The alias to put into text that is STORED for other people (a task title): blinded for everyone, nobody's reveal counts. */
export async function storedAlias(db: Db, candidateId: string): Promise<string | null> {
  const m = await blindedCandidates(db, { userId: null }, [candidateId]);
  const info = m.get(candidateId);
  return info ? aliasOf(info.applicationId) : null;
}

/** Replaces every occurrence of a real name in a text with the alias. */
export const maskNameInText = (text: string, name: string | null | undefined, alias: string) =>
  name ? text.split(name).join(alias) : text;

const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Masks a person in free text for a viewer who must not know who they are: the full name, every part of the name (first, middle, last,
 * case insensitive, also with an ending like "Asha's"), nicknames (the start of a longer name, and any given in `also`), the words of the email address before the
 * @ (asha.rao gives "asha" and "rao" even when the name is not in the text), the email address itself and the phone number in any
 * spacing. Parts of two letters or fewer are left alone so common words do not turn into aliases.
 */
export function maskPersonInText(
  text: string,
  who: {
    name?: string | null;
    email?: string | null;
    phone?: string | null;
    also?: (string | null | undefined)[];
  },
  alias: string,
): string {
  let out = text;
  if (who.email) {
    const e = who.email.trim();
    out = out.replace(new RegExp(escapeRe(e), "gi"), alias);
  }
  const digits = (who.phone ?? "").replace(/\D/g, "");
  if (digits.length >= 8) {
    const tail = digits.slice(-10).split("").join("[\\s().-]*");
    out = out.replace(new RegExp(`(?:\\+?\\d{1,3}[\\s().-]*)?${tail}`, "g"), alias);
  }
  const words = new Set<string>();
  const add = (v: string | null | undefined, shortForms = false) => {
    for (const w of (v ?? "").split(/[\s._\-+0-9@]+/)) {
      if (w.length <= 2) continue;
      words.add(w);
      // nicknames are mostly the start of the name: Sam for Samuel, Alex for Alexander, Chris for Christopher
      if (shortForms && w.length >= 5) for (let n = 3; n < w.length; n++) words.add(w.slice(0, n));
    }
  };
  if (who.name) {
    out = out.replace(new RegExp(escapeRe(who.name.trim()), "gi"), alias);
    add(who.name, true);
  }
  add(who.email?.split("@")[0]);
  for (const a of who.also ?? []) add(a);
  for (const w of [...words].sort((a, b) => b.length - a.length))
    out = out.replace(
      new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(w)}(?![\\p{L}\\p{N}])`, "giu"),
      alias,
    );
  return out;
}

/** Keys of a pipeline card or candidate list row that identify a person. */
export function maskCard<T extends Record<string, unknown>>(row: T, alias: string): T {
  return { ...row, full_name: alias, headline: null, city: null, blinded: true };
}

export async function setBlindMode(actor: Actor, jobId: string, on: boolean) {
  const job = await loadJobFor(actor, jobId, "screening.manage");
  if (job.blindMode === on) return { job_id: job.id, blind_mode: on };
  await actor.db.update(jobs).set({ blindMode: on }).where(eq(jobs.id, job.id));
  await audit(
    actor,
    on ? "job.blind_mode_on" : "job.blind_mode_off",
    "job",
    job.id,
    { blind_mode: job.blindMode },
    { blind_mode: on },
  );
  return { job_id: job.id, blind_mode: on };
}

export async function setAutoScore(actor: Actor, jobId: string, on: boolean) {
  const job = await loadJobFor(actor, jobId, "screening.manage");
  await actor.db.update(jobs).set({ autoScoreNew: on }).where(eq(jobs.id, job.id));
  await audit(
    actor,
    "job.auto_score_changed",
    "job",
    job.id,
    { auto_score_new: job.autoScoreNew },
    { auto_score_new: on },
  );
  return { job_id: job.id, auto_score_new: on };
}

export async function unblind(
  actor: Actor,
  applicationId: string,
  reason: string,
  opts: { dryRun?: boolean } = {},
) {
  const id = uuidOr404(applicationId, "application");
  const why = reason.trim();
  if (why.length < 3) throw E.invalid("Say why you are un-blinding (a few words)");
  const [a] = await actor.db
    .select({
      id: applications.id,
      jobId: applications.jobId,
      candidateId: applications.candidateId,
    })
    .from(applications)
    .where(
      and(
        eq(applications.id, id),
        eq(applications.workspaceId, actor.workspaceId),
        applicationScope(actor, "applications"),
      ),
    );
  if (!a) throw E.notFound("No such application");
  await loadJobFor(actor, a.jobId, "screening.manage");
  if (opts.dryRun)
    return {
      dry_run: true,
      would:
        "Show name, photo, college and address of this candidate to you and write an audit entry",
      application_id: a.id,
    };
  await actor.db
    .insert(blindReveals)
    .values({
      workspaceId: actor.workspaceId,
      applicationId: a.id,
      userId: actor.userId as string,
      reason: why.slice(0, 300),
    })
    .onConflictDoNothing();
  await audit(actor, "application.unblinded", "application", a.id, undefined, {
    job_id: a.jobId,
    candidate_id: a.candidateId,
    reason: why.slice(0, 300),
  });
  await fire(actor, "application.unblinded", {
    application_id: a.id,
    job_id: a.jobId,
    candidate_id: a.candidateId,
  });
  return { application_id: a.id, revealed: true };
}

/** The anonymised resume text a blinded viewer may read instead of the original file. */
export async function anonymisedResume(actor: Actor, applicationId: string) {
  // the hiring team only: an Interviewer who can see this application (by panel) or an Agency user gets no screening views
  need(actor, "screening.view");
  if (!isInternal(actor)) throw E.forbidden("Only the hiring team can read the anonymised resume");
  const id = uuidOr404(applicationId, "application");
  const [a] = await actor.db
    .select({ id: applications.id, jobId: applications.jobId })
    .from(applications)
    .where(
      and(
        eq(applications.id, id),
        eq(applications.workspaceId, actor.workspaceId),
        applicationScope(actor, "applications"),
      ),
    );
  if (!a) throw E.notFound("No such application");
  await loadJobFor(actor, a.jobId, "screening.view");
  const input = await loadScoringInput(actor.db, actor.workspaceId, id);
  if (!input) throw E.notFound("No such application");
  const prep = await prepareText(input, await stripCollegesSetting(actor.db, actor.workspaceId));
  return { application_id: id, alias: aliasOf(id), lines: prep.lines, removed: prep.counts };
}

/** Candidate 360 output for a blinded candidate: identity, contact, files and profile identity fields are replaced. */
export async function maskCandidateOutput<T extends Record<string, any>>(
  out: T,
  info: { applicationId: string },
  actor?: Pick<Actor, "db" | "workspaceId">,
): Promise<T> {
  const alias = aliasOf(info.applicationId);
  const profile = out.profile
    ? {
        ...out.profile,
        data: await stripProfile(
          out.profile.data,
          [out.full_name, out.headline].filter((x): x is string => typeof x === "string"),
          actor ? await stripCollegesSetting(actor.db, actor.workspaceId) : true,
        ),
      }
    : null;
  return {
    ...out,
    full_name: alias,
    headline: null,
    city: null,
    email: undefined,
    phone: undefined,
    current_ctc: undefined,
    expected_ctc: undefined,
    identities: [],
    duplicates: [],
    files: (out.files ?? []).map((f: any, i: number) => ({
      ...f,
      name: `Resume ${i + 1} (anonymised)`,
    })),
    profile,
    blind: { on: true, application_id: info.applicationId, alias },
  };
}

/**
 * The profile a blinded viewer may see, built from an allowlist: skills, experience (company, title, months), certifications, and degree
 * and field of study. Everything else (summary, languages, links, location, pay, photo, birth date, free notes) is dropped, and the text that
 * stays goes through the same redaction as scoring (names, colleges, cues).
 */
async function stripProfile(
  data: unknown,
  names: string[],
  stripColleges: boolean,
): Promise<unknown> {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as Record<string, any>;
  const str = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const skills = (Array.isArray(d.skills) ? d.skills : []).map(str).filter(Boolean).slice(0, 80);
  const certifications = (Array.isArray(d.certifications) ? d.certifications : [])
    .map(str)
    .filter(Boolean)
    .slice(0, 40);
  const experience = (Array.isArray(d.experience) ? d.experience : [])
    .slice(0, 40)
    .map((e: any) => ({
      company: str(e?.company),
      title: str(e?.title),
      months: num(e?.months),
    }));
  const education = (Array.isArray(d.education) ? d.education : []).slice(0, 20).map((e: any) => ({
    degree: str(e?.degree),
    field: str(e?.field),
  }));
  const totalExperienceMonths = num(d.totalExperienceMonths ?? d.total_experience_months);
  // one redaction pass over every string that stays (one per line, so the rules keep the order)
  const flat: string[] = [
    ...skills,
    ...certifications,
    ...experience.flatMap((e: any) => [e.company, e.title]),
    ...education.flatMap((e: any) => [e.degree, e.field]),
  ];
  const red = flat.length
    ? (
        await redactForScoring(flat.map((x) => x || "-").join("\n"), {
          names: names.filter(Boolean),
          stripColleges,
        })
      ).text.split("\n")
    : [];
  let i = 0;
  const next = () => {
    const v = red[i++] ?? "";
    return v === "-" ? "" : v;
  };
  return {
    skills: skills.map(next),
    certifications: certifications.map(next),
    experience: experience.map((e: any) => ({ company: next(), title: next(), months: e.months })),
    education: education.map(() => ({ degree: next(), field: next() })),
    total_experience_months: totalExperienceMonths,
  };
}

export { inArray };

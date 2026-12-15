/**
 * Test scores, no-shows and result publishing. Scores come from the Phase 3B assessment results; the shortlist is a PROPOSAL from the cut-off
 * a person sets, previewed first. Publishing needs a person in the web app with the hash of what they previewed. Nothing here rejects an
 * application: "not selected" is a campus label shown to the TPO and the student; the pipeline stays in the hands of the recruiter.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { parseIn } from "../offers/parse";
import { E, audit, fire, need, uuidOr404, type Actor } from "../ats/ctx";
import { campusBatches, campusDrives, campusStudents } from "../db/schema";
import { loadDrive, previewHash, chunk } from "./common";

type Db = Actor["db"];

/** Copies finished test scores onto the students (set-based, safe to run again). Returns how many students now have a score. */
export async function syncScores(
  db: Db,
  driveId: string,
): Promise<{ scored: number; awaiting_grading: number }> {
  const [d] = await db.select().from(campusDrives).where(eq(campusDrives.id, driveId));
  if (!d?.assessmentId) return { scored: 0, awaiting_grading: 0 };
  await db.execute(sql`
    update campus_students s set test_percent = r.percent,
      status = case when s.status in ('invited','tested') then 'tested' else s.status end,
      updated_at = now()
    from assessment_invites i
      join assessment_attempts t on t.invite_id = i.id
      join assessment_results r on r.attempt_id = t.id
    where s.drive_id = ${d.id} and i.assessment_id = ${d.assessmentId} and i.application_id = s.application_id
      and i.status <> 'revoked' and t.status = 'submitted'`);
  const [c] = await db.execute<{ scored: number; waiting: number }>(sql`
    select count(*) filter (where s.test_percent is not null)::int scored,
      count(*) filter (where s.test_percent is null and s.status = 'invited' and exists (
        select 1 from assessment_invites i join assessment_attempts t on t.invite_id = i.id
        where i.assessment_id = ${d.assessmentId} and i.application_id = s.application_id and t.status = 'submitted'))::int waiting
    from campus_students s where s.drive_id = ${d.id}`);
  return { scored: c?.scored ?? 0, awaiting_grading: c?.waiting ?? 0 };
}

/** Students who were invited and never opened the test are marked "did not attend". Nothing else about them changes. */
export async function sweepNoShows(db: Db, driveId: string): Promise<number> {
  const [d] = await db.select().from(campusDrives).where(eq(campusDrives.id, driveId));
  if (!d?.assessmentId) return 0;
  const rows = await db.execute<{ id: string }>(sql`
    update campus_students s set status = 'no_show', updated_at = now()
    where s.drive_id = ${d.id} and s.status = 'invited' and not exists (
      select 1 from assessment_invites i join assessment_attempts t on t.invite_id = i.id
      where i.assessment_id = ${d.assessmentId} and i.application_id = s.application_id)
    returning s.id`);
  return [...rows].length;
}

/** The end of the test stage: collect scores, settle no-shows. Safe to run again. */
export async function closeTesting(actor: Actor, driveId: string) {
  need(actor, "campus.manage");
  const d = await loadDrive(actor, driveId);
  const s = await syncScores(actor.db, d.id);
  const noShows = await sweepNoShows(actor.db, d.id);
  await audit(actor, "campus.testing_closed", "campus_drive", d.id, undefined, {
    ...s,
    no_shows: noShows,
  });
  return { ...s, no_shows: noShows };
}

export const ResultRule = z.object({
  cutoff_percent: z.number().min(0).max(100),
  /** at most this many are shortlisted; the next best (above the cut-off) are waitlisted */
  shortlist_max: z.number().int().min(1).max(20000).optional(),
  /** between this percent and the cut-off: waitlisted */
  waitlist_from_percent: z.number().min(0).max(100).optional(),
});
export type ResultRule = z.input<typeof ResultRule>;

interface Planned {
  id: string;
  decision: "shortlisted" | "waitlisted" | "not_selected";
  percent: number | null;
  by: "rule" | "person";
}

async function plan(actor: Actor, driveId: string, rule: z.infer<typeof ResultRule>) {
  const rows = await actor.db
    .select()
    .from(campusStudents)
    .where(
      and(
        eq(campusStudents.driveId, driveId),
        inArray(campusStudents.status, ["tested", "shortlisted", "waitlisted", "not_selected"]),
      ),
    );
  const open = rows.filter((r) => !r.resultPublishedAt);
  const sorted = [...open].sort(
    (a, b) =>
      Number(b.testPercent ?? -1) - Number(a.testPercent ?? -1) ||
      a.createdAt.getTime() - b.createdAt.getTime(),
  );
  let shortlisted = 0;
  const out: Planned[] = [];
  for (const s of sorted) {
    const pct = s.testPercent == null ? null : Number(s.testPercent);
    if (s.resultStatus) {
      out.push({
        id: s.id,
        decision: s.resultStatus as Planned["decision"],
        percent: pct,
        by: "person",
      });
      if (s.resultStatus === "shortlisted") shortlisted++;
      continue;
    }
    if (pct == null) continue;
    let decision: Planned["decision"] = "not_selected";
    if (pct >= rule.cutoff_percent) {
      if (rule.shortlist_max && shortlisted >= rule.shortlist_max) decision = "waitlisted";
      else {
        decision = "shortlisted";
        shortlisted++;
      }
    } else if (rule.waitlist_from_percent != null && pct >= rule.waitlist_from_percent)
      decision = "waitlisted";
    out.push({ id: s.id, decision, percent: pct, by: "rule" });
  }
  const counts = { shortlisted: 0, waitlisted: 0, not_selected: 0 };
  for (const p of out) counts[p.decision]++;
  const skipped = {
    already_published: rows.length - open.length,
    no_score: open.filter((r) => r.testPercent == null && !r.resultStatus).length,
  };
  return { planned: out, counts, skipped };
}

export async function previewResults(
  actor: Actor,
  driveId: string,
  raw: ResultRule,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  const d = await loadDrive(actor, driveId);
  const rule = parseIn(ResultRule, raw);
  const sync = await syncScores(actor.db, d.id);
  const p = await plan(actor, d.id, rule);
  const hash = previewHash(
    "results",
    p.planned.map((x) => `${x.id}:${x.decision}`),
    rule,
  );
  const out = {
    rule,
    counts: p.counts,
    skipped: p.skipped,
    awaiting_grading: sync.awaiting_grading,
    people: p.planned.length,
    preview_hash: hash,
    note: "This is a proposal from your cut-off. Nothing is published until a person confirms it in the web app.",
  };
  if (opts.dryRun) return { dry_run: true, ...out };
  const [b] = await actor.db
    .insert(campusBatches)
    .values({
      workspaceId: actor.workspaceId,
      driveId: d.id,
      kind: "results",
      previewHash: hash,
      params: rule,
      counts: { ...p.counts, ...p.skipped },
      createdBy: actor.userId,
    })
    .returning();
  return { dry_run: false, batch_id: b.id, ...out };
}

export async function confirmResults(
  actor: Actor,
  driveId: string,
  input: { batch_id: string; preview_hash: string },
  opts: { dryRun?: boolean; viaSession: boolean },
) {
  need(actor, "campus.manage");
  const d = await loadDrive(actor, driveId);
  if (!opts.viaSession) throw E.forbidden("A person publishes results in the Magnet app");
  const [b] = await actor.db
    .select()
    .from(campusBatches)
    .where(
      and(
        eq(campusBatches.id, uuidOr404(input.batch_id, "batch")),
        eq(campusBatches.driveId, d.id),
        eq(campusBatches.kind, "results"),
      ),
    );
  if (!b) throw E.notFound("No such preview");
  if (b.status !== "previewed") throw E.conflict(`This preview is ${b.status}`);
  const rule = parseIn(ResultRule, b.params);
  await syncScores(actor.db, d.id);
  const p = await plan(actor, d.id, rule);
  const hash = previewHash(
    "results",
    p.planned.map((x) => `${x.id}:${x.decision}`),
    rule,
  );
  if (hash !== input.preview_hash || hash !== b.previewHash)
    throw E.conflict(
      "The scores or decisions changed since the preview. Look at the new preview and confirm again.",
    );
  if (opts.dryRun) return { dry_run: true, would_publish: p.planned.length, counts: p.counts };
  const claimed = await actor.db
    .update(campusBatches)
    .set({
      status: "done",
      confirmedBy: actor.userId,
      confirmedAt: new Date(),
      counts: { ...p.counts, ...p.skipped },
    })
    .where(and(eq(campusBatches.id, b.id), eq(campusBatches.status, "previewed")))
    .returning({ id: campusBatches.id });
  if (!claimed.length) throw E.conflict("These results were already published");
  const now = new Date();
  for (const decision of ["shortlisted", "waitlisted", "not_selected"] as const)
    for (const ids of chunk(
      p.planned.filter((x) => x.decision === decision).map((x) => x.id),
      500,
    ))
      await actor.db
        .update(campusStudents)
        .set({ status: decision, resultStatus: decision, resultPublishedAt: now })
        .where(inArray(campusStudents.id, ids));
  await audit(actor, "campus.results_published", "campus_drive", d.id, undefined, p.counts);
  await fire(actor, "campus.results_published", {
    drive_id: d.id,
    college_id: d.collegeId,
    ...p.counts,
  });
  return { dry_run: false, published: p.planned.length, counts: p.counts };
}

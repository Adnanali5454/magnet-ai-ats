/**
 * Merge two candidate records into one person (plan 7.3). Everything that belongs to the merged record moves to the survivor in one
 * transaction; rows that would collide (same job, same tag, same pool, same contact) stay on the merged record. The audit row holds the ids of
 * every row that moved plus the survivor's old field values, so Undo is exact within the window (7 days).
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  applicationEvents,
  applications,
  candidateFiles,
  candidateIdentities,
  candidateMerges,
  candidateProfiles,
  candidateTags,
  candidates,
  commsMessages,
  commsSuppressions,
  commsThreads,
  consents,
  duplicateReviews,
  injectionFlags,
  notes,
  poolMembers,
  tasks,
} from "../db/schema";
import { loadVisibleCandidate } from "../ats/candidates";
import { E, audit, fire, has, need, uuidOr404, type Actor } from "../ats/ctx";
import { searchTextOf } from "../ats/candidates";
import { maskIdentityRows } from "../screening/blind";

export const UNDO_WINDOW_DAYS = 7;
type Moved = {
  identities: string[];
  files: string[];
  filesWereCurrent: string[];
  profiles: { id: string; version: number; wasCurrent: boolean }[];
  applications: string[];
  events: string[];
  notes: string[];
  tasks: string[];
  consents: string[];
  tags: string[];
  poolMembers: string[];
  flags: string[];
  /** communication hub rows (older merges have none) */
  commsThreads?: string[];
  commsMessages?: string[];
};
const FIELDS = [
  "headline",
  "currentCompany",
  "currentTitle",
  "city",
  "totalExperienceMonths",
  "noticePeriodDays",
  "currentCtcEnc",
  "expectedCtcEnc",
  "emailEnc",
  "emailIdx",
  "phoneEnc",
  "phoneIdx",
  "ownerId",
  "sourceId",
] as const;
type Field = (typeof FIELDS)[number];

export interface MergeOptions {
  /** per field: take the value from "survivor" (default when set) or "merged" */
  fieldChoices?: Partial<Record<Field, "survivor" | "merged">>;
  dryRun?: boolean;
}

export async function mergeCandidates(
  actor: Actor,
  survivorId: string,
  mergedId: string,
  opts: MergeOptions = {},
) {
  if (!has(actor, "magnet_admin", "recruiter"))
    throw E.forbidden("Only a recruiter or admin can merge people");
  need(actor, "candidates.write");
  if (survivorId === mergedId) throw E.invalid("Pick two different people");
  const s = await loadVisibleCandidate(actor, uuidOr404(survivorId, "candidate"));
  const m = await loadVisibleCandidate(actor, uuidOr404(mergedId, "candidate"));
  if (s.status === "merged" || m.status === "merged")
    throw E.conflict("One of these records was already merged");
  const sApps = await actor.db
    .select({ id: applications.id, jobId: applications.jobId })
    .from(applications)
    .where(eq(applications.candidateId, s.id));
  const mApps = await actor.db
    .select({ id: applications.id, jobId: applications.jobId })
    .from(applications)
    .where(eq(applications.candidateId, m.id));
  const sJobs = new Set(sApps.map((a) => a.jobId));
  const movableApps = mApps.filter((a) => !sJobs.has(a.jobId));
  if (opts.dryRun) {
    const [sv, mg] = await maskIdentityRows(
      actor.db,
      actor,
      [
        { id: s.id, full_name: s.fullName },
        { id: m.id, full_name: m.fullName },
      ],
      (r) => ({ candidateId: r.id }),
      (r, alias) => ({ ...r, full_name: alias }),
    );
    return {
      dry_run: true,
      survivor: sv,
      merged: mg,
      applications_moved: movableApps.length,
      applications_left_behind: mApps.length - movableApps.length,
    };
  }

  const moved: Moved = {
    identities: [],
    files: [],
    filesWereCurrent: [],
    profiles: [],
    applications: [],
    events: [],
    notes: [],
    tasks: [],
    consents: [],
    tags: [],
    poolMembers: [],
    flags: [],
    commsThreads: [],
    commsMessages: [],
  };
  const survivorBefore: Record<string, unknown> = {};
  const choices: Record<string, string> = {};
  const mergeId = await actor.db.transaction(async (tx) => {
    // identities: move the ones the survivor does not have
    const sIdent = await tx
      .select()
      .from(candidateIdentities)
      .where(eq(candidateIdentities.candidateId, s.id));
    const have = new Set(sIdent.map((i) => `${i.kind}|${i.valueIdx}`));
    const mIdent = await tx
      .select()
      .from(candidateIdentities)
      .where(eq(candidateIdentities.candidateId, m.id));
    const moveIdent = mIdent.filter((i) => !have.has(`${i.kind}|${i.valueIdx}`));
    if (moveIdent.length) {
      await tx
        .update(candidateIdentities)
        .set({ candidateId: s.id, isPrimary: false })
        .where(
          inArray(
            candidateIdentities.id,
            moveIdent.map((i) => i.id),
          ),
        );
      moved.identities = moveIdent.map((i) => i.id);
    }
    // files: the merged person's resumes become history
    const mFiles = await tx
      .select()
      .from(candidateFiles)
      .where(eq(candidateFiles.candidateId, m.id));
    if (mFiles.length) {
      moved.files = mFiles.map((f) => f.id);
      moved.filesWereCurrent = mFiles.filter((f) => f.isCurrent).map((f) => f.id);
      const sHasResume =
        (
          await tx
            .select({ id: candidateFiles.id })
            .from(candidateFiles)
            .where(
              and(
                eq(candidateFiles.candidateId, s.id),
                eq(candidateFiles.isCurrent, true),
                eq(candidateFiles.kind, "resume"),
              ),
            )
        ).length > 0;
      await tx
        .update(candidateFiles)
        .set({ candidateId: s.id, ...(sHasResume ? { isCurrent: false } : {}) })
        .where(inArray(candidateFiles.id, moved.files));
    }
    // profile versions are renumbered after the survivor's
    const [lastP] = await tx
      .select({ v: candidateProfiles.version })
      .from(candidateProfiles)
      .where(eq(candidateProfiles.candidateId, s.id))
      .orderBy(desc(candidateProfiles.version))
      .limit(1);
    let v = lastP?.v ?? 0;
    const mProf = await tx
      .select()
      .from(candidateProfiles)
      .where(eq(candidateProfiles.candidateId, m.id))
      .orderBy(candidateProfiles.version);
    for (const p of mProf) {
      v++;
      moved.profiles.push({ id: p.id, version: p.version, wasCurrent: p.isCurrent });
      await tx
        .update(candidateProfiles)
        .set({ candidateId: s.id, version: v, isCurrent: false })
        .where(eq(candidateProfiles.id, p.id));
    }
    if (movableApps.length) {
      moved.applications = movableApps.map((a) => a.id);
      await tx
        .update(applications)
        .set({ candidateId: s.id })
        .where(inArray(applications.id, moved.applications));
      const ev = await tx
        .select({ id: applicationEvents.id })
        .from(applicationEvents)
        .where(
          and(
            eq(applicationEvents.candidateId, m.id),
            inArray(applicationEvents.applicationId, moved.applications),
          ),
        );
      moved.events.push(...ev.map((e) => e.id));
    }
    const evOther = await tx
      .select({ id: applicationEvents.id })
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.candidateId, m.id),
          sql`${applicationEvents.applicationId} is null`,
        ),
      );
    moved.events.push(...evOther.map((e) => e.id));
    if (moved.events.length)
      await tx
        .update(applicationEvents)
        .set({ candidateId: s.id })
        .where(inArray(applicationEvents.id, moved.events));
    for (const [tbl, key] of [
      [notes, "notes"],
      [tasks, "tasks"],
      [consents, "consents"],
      [injectionFlags, "flags"],
      [commsThreads, "commsThreads"],
      [commsMessages, "commsMessages"],
    ] as const) {
      const rows = await tx.select({ id: tbl.id }).from(tbl).where(eq(tbl.candidateId, m.id));
      if (rows.length) {
        moved[key] = rows.map((r) => r.id);
        await tx.update(tbl).set({ candidateId: s.id }).where(inArray(tbl.id, moved[key]));
      }
    }
    // an opt-out on the merged record also binds the survivor, and stays if the merge is undone (the safe side)
    const sup = await tx
      .select()
      .from(commsSuppressions)
      .where(eq(commsSuppressions.candidateId, m.id));
    for (const x of sup)
      await tx
        .insert(commsSuppressions)
        .values({
          workspaceId: x.workspaceId,
          candidateId: s.id,
          channel: x.channel,
          reason: x.reason,
          since: x.since,
        })
        .onConflictDoNothing();
    const sTags = new Set(
      (
        await tx
          .select({ t: candidateTags.tagId })
          .from(candidateTags)
          .where(eq(candidateTags.candidateId, s.id))
      ).map((x) => x.t),
    );
    const mTags = (
      await tx.select().from(candidateTags).where(eq(candidateTags.candidateId, m.id))
    ).filter((x) => !sTags.has(x.tagId));
    if (mTags.length) {
      moved.tags = mTags.map((x) => x.id);
      await tx
        .update(candidateTags)
        .set({ candidateId: s.id })
        .where(inArray(candidateTags.id, moved.tags));
    }
    const sPools = new Set(
      (
        await tx
          .select({ p: poolMembers.poolId })
          .from(poolMembers)
          .where(eq(poolMembers.candidateId, s.id))
      ).map((x) => x.p),
    );
    const mPools = (
      await tx.select().from(poolMembers).where(eq(poolMembers.candidateId, m.id))
    ).filter((x) => !sPools.has(x.poolId));
    if (mPools.length) {
      moved.poolMembers = mPools.map((x) => x.id);
      await tx
        .update(poolMembers)
        .set({ candidateId: s.id })
        .where(inArray(poolMembers.id, moved.poolMembers));
    }
    // survivor fields: keep its own, fill the blanks from the merged record, unless a field was chosen by hand
    const patch: Record<string, unknown> = {};
    for (const f of FIELDS) {
      const sv = s[f];
      const mv = m[f];
      const pick = opts.fieldChoices?.[f] ?? (sv == null || sv === "" ? "merged" : "survivor");
      choices[f] = pick;
      if (pick === "merged" && mv != null && mv !== sv) {
        survivorBefore[f] = sv ?? null;
        patch[f] = mv;
      }
    }
    const skills = [...new Set([...(s.skills as string[]), ...(m.skills as string[])])].slice(
      0,
      60,
    );
    if (skills.length !== (s.skills as string[]).length) {
      survivorBefore.skills = s.skills;
      patch.skills = skills;
    }
    const merged = { ...s, ...patch } as typeof s;
    patch.searchText = searchTextOf({
      fullName: merged.fullName,
      headline: merged.headline,
      currentCompany: merged.currentCompany,
      currentTitle: merged.currentTitle,
      city: merged.city,
      skills,
    });
    survivorBefore.searchText = s.searchText;
    patch.lastActivityAt = new Date();
    await tx.update(candidates).set(patch).where(eq(candidates.id, s.id));
    await tx
      .update(candidates)
      .set({ status: "merged", emailEnc: null, emailIdx: null, phoneEnc: null, phoneIdx: null })
      .where(eq(candidates.id, m.id));
    const [row] = await tx
      .insert(candidateMerges)
      .values({
        workspaceId: actor.workspaceId,
        survivorId: s.id,
        mergedId: m.id,
        snapshot: {
          moved,
          survivorBefore,
          mergedBefore: {
            status: m.status,
            emailEnc: m.emailEnc,
            emailIdx: m.emailIdx,
            phoneEnc: m.phoneEnc,
            phoneIdx: m.phoneIdx,
          },
        },
        fieldChoices: choices,
        mergedBy: actor.userId,
        undoUntil: new Date(Date.now() + UNDO_WINDOW_DAYS * 86400_000),
      })
      .returning({ id: candidateMerges.id });
    await tx
      .update(duplicateReviews)
      .set({ status: "merged", decidedBy: actor.userId, decidedAt: new Date(), mergeId: row.id })
      .where(
        and(
          eq(duplicateReviews.status, "open"),
          inArray(duplicateReviews.candidateId, [s.id, m.id]),
          inArray(duplicateReviews.matchId, [s.id, m.id]),
        ),
      );
    await tx.insert(applicationEvents).values({
      workspaceId: actor.workspaceId,
      candidateId: s.id,
      type: "merged",
      actorId: actor.userId,
      actorLabel: actor.label,
      data: { merged_id: m.id, merged_name: m.fullName, merge_id: row.id },
    });
    return row.id;
  });
  await audit(
    actor,
    "candidate.merged",
    "candidate",
    s.id,
    { merged_id: m.id },
    { merge_id: mergeId, applications_moved: moved.applications.length },
  );
  await fire(actor, "candidate.merged", { candidate_id: s.id, merged_id: m.id, merge_id: mergeId });
  return {
    merge_id: mergeId,
    survivor_id: s.id,
    merged_id: m.id,
    applications_moved: moved.applications.length,
    applications_left_behind: mApps.length - moved.applications.length,
    undo_until: new Date(Date.now() + UNDO_WINDOW_DAYS * 86400_000).toISOString(),
  };
}

export async function undoMerge(actor: Actor, mergeId: string) {
  if (!has(actor, "magnet_admin", "recruiter"))
    throw E.forbidden("Only a recruiter or admin can undo a merge");
  const [row] = await actor.db
    .select()
    .from(candidateMerges)
    .where(
      and(
        eq(candidateMerges.id, uuidOr404(mergeId, "merge")),
        eq(candidateMerges.workspaceId, actor.workspaceId),
      ),
    );
  if (!row) throw E.notFound("No such merge");
  if (row.undoneAt) throw E.conflict("This merge was already undone");
  if (row.undoUntil < new Date()) throw E.conflict("The undo window for this merge has passed");
  const snap = row.snapshot as {
    moved: Moved;
    survivorBefore: Record<string, unknown>;
    mergedBefore: Record<string, unknown>;
  };
  const mv = snap.moved;
  await actor.db.transaction(async (tx) => {
    const back = (tbl: { id: never; candidateId: never }, ids: string[]) =>
      ids.length
        ? tx
            .update(tbl as never)
            .set({ candidateId: row.mergedId } as never)
            .where(inArray((tbl as { id: never }).id, ids))
        : Promise.resolve();
    await back(candidateIdentities as never, mv.identities);
    await back(candidateFiles as never, mv.files);
    if (mv.filesWereCurrent.length)
      await tx
        .update(candidateFiles)
        .set({ isCurrent: true })
        .where(inArray(candidateFiles.id, mv.filesWereCurrent));
    for (const p of mv.profiles)
      await tx
        .update(candidateProfiles)
        .set({ candidateId: row.mergedId, version: p.version, isCurrent: p.wasCurrent })
        .where(eq(candidateProfiles.id, p.id));
    await back(applications as never, mv.applications);
    await back(applicationEvents as never, mv.events);
    await back(notes as never, mv.notes);
    await back(tasks as never, mv.tasks);
    await back(consents as never, mv.consents);
    await back(candidateTags as never, mv.tags);
    await back(poolMembers as never, mv.poolMembers);
    await back(injectionFlags as never, mv.flags);
    await back(commsThreads as never, mv.commsThreads ?? []);
    await back(commsMessages as never, mv.commsMessages ?? []);
    const before = snap.survivorBefore as Record<string, unknown>;
    if (Object.keys(before).length)
      await tx
        .update(candidates)
        .set(before as never)
        .where(eq(candidates.id, row.survivorId));
    await tx
      .update(candidates)
      .set({ ...(snap.mergedBefore as object) } as never)
      .where(eq(candidates.id, row.mergedId));
    await tx
      .update(candidateMerges)
      .set({ undoneAt: new Date(), undoneBy: actor.userId })
      .where(eq(candidateMerges.id, row.id));
    await tx
      .update(duplicateReviews)
      .set({ status: "open", decidedBy: null, decidedAt: null, mergeId: null })
      .where(eq(duplicateReviews.mergeId, row.id));
    await tx.insert(applicationEvents).values({
      workspaceId: actor.workspaceId,
      candidateId: row.survivorId,
      type: "merge_undone",
      actorId: actor.userId,
      actorLabel: actor.label,
      data: { merged_id: row.mergedId, merge_id: row.id },
    });
  });
  await audit(actor, "candidate.merge_undone", "candidate", row.survivorId, undefined, {
    merge_id: row.id,
    merged_id: row.mergedId,
  });
  return { merge_id: row.id, survivor_id: row.survivorId, restored_id: row.mergedId };
}

export async function listMerges(actor: Actor, candidateId?: string) {
  const rows = await actor.db
    .select()
    .from(candidateMerges)
    .where(
      and(
        eq(candidateMerges.workspaceId, actor.workspaceId),
        candidateId ? eq(candidateMerges.survivorId, candidateId) : sql`true`,
      ),
    )
    .orderBy(desc(candidateMerges.createdAt))
    .limit(50);
  return rows.map((r) => ({
    id: r.id,
    survivor_id: r.survivorId,
    merged_id: r.mergedId,
    merged_at: r.createdAt.toISOString(),
    undo_until: r.undoUntil.toISOString(),
    undone_at: r.undoneAt?.toISOString() ?? null,
    can_undo: !r.undoneAt && r.undoUntil > new Date(),
  }));
}

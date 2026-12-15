/** The duplicates screen: probable duplicates found by intake, side by side, to merge or keep separate. */
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { applications, candidateFiles, candidates, duplicateReviews, sources } from "../db/schema";
import { E, audit, has, uuidOr404, type Actor } from "../ats/ctx";
import { maskIdentityRows } from "../screening/blind";
import { mergeCandidates } from "./merge";
import { parseOrInvalid } from "./validate";

type C = typeof candidates.$inferSelect;
async function side(actor: Actor, c: C) {
  const [{ n: apps }] = await actor.db
    .select({ n: sql<number>`count(*)::int` })
    .from(applications)
    .where(eq(applications.candidateId, c.id));
  const [{ n: files }] = await actor.db
    .select({ n: sql<number>`count(*)::int` })
    .from(candidateFiles)
    .where(eq(candidateFiles.candidateId, c.id));
  const src = c.sourceId
    ? ((
        await actor.db
          .select({ name: sources.name })
          .from(sources)
          .where(eq(sources.id, c.sourceId))
      )[0]?.name ?? null)
    : null;
  const row = {
    id: c.id,
    full_name: c.fullName,
    headline: c.headline as string | null,
    current_company: c.currentCompany,
    current_title: c.currentTitle,
    city: c.city as string | null,
    total_experience_months: c.totalExperienceMonths,
    skills: (c.skills as string[]).slice(0, 8),
    applications: apps,
    files,
    source: src,
    created_at: c.createdAt.toISOString(),
    status: c.status,
  };
  const [shown] = await maskIdentityRows(
    actor.db,
    actor,
    [row],
    (r) => ({ candidateId: r.id }),
    (r, alias) => ({ ...r, full_name: alias, headline: null, city: null }),
  );
  return shown;
}

export async function listDuplicates(actor: Actor, opts: { status?: string; limit?: number } = {}) {
  if (!has(actor, "magnet_admin", "recruiter", "coordinator")) throw E.forbidden();
  const rows = await actor.db
    .select()
    .from(duplicateReviews)
    .where(
      and(
        eq(duplicateReviews.workspaceId, actor.workspaceId),
        eq(duplicateReviews.status, opts.status ?? "open"),
      ),
    )
    .orderBy(sql`${duplicateReviews.confidence} desc`, duplicateReviews.createdAt)
    .limit(Math.min(opts.limit ?? 50, 200));
  const ids = [...new Set(rows.flatMap((r) => [r.candidateId, r.matchId]))];
  const cs = ids.length
    ? await actor.db.select().from(candidates).where(inArray(candidates.id, ids))
    : [];
  const byId = new Map(cs.map((c) => [c.id, c]));
  const out = [];
  for (const r of rows) {
    const a = byId.get(r.candidateId);
    const b = byId.get(r.matchId);
    if (!a || !b) continue;
    out.push({
      id: r.id,
      status: r.status,
      matched_on: r.matchedOn as string[],
      confidence: r.confidence,
      newer: await side(actor, a),
      existing: await side(actor, b),
      created_at: r.createdAt.toISOString(),
    });
  }
  return out;
}

export const DuplicateDecision = z.object({
  action: z.enum(["merge", "keep_separate"]),
  survivorId: z.string().uuid().optional(),
});
export async function decideDuplicate(
  actor: Actor,
  id: string,
  raw: z.input<typeof DuplicateDecision>,
  dryRun = false,
) {
  if (!has(actor, "magnet_admin", "recruiter"))
    throw E.forbidden("Only a recruiter or admin can decide on duplicates");
  const d = parseOrInvalid(DuplicateDecision, raw);
  const [r] = await actor.db
    .select()
    .from(duplicateReviews)
    .where(
      and(
        eq(duplicateReviews.id, uuidOr404(id, "duplicate review")),
        eq(duplicateReviews.workspaceId, actor.workspaceId),
      ),
    );
  if (!r) throw E.notFound("No such duplicate review");
  if (r.status !== "open")
    throw E.conflict(`This was already decided (${r.status.replace("_", " ")})`);
  if (d.action === "keep_separate") {
    if (dryRun)
      return {
        dry_run: true,
        would: "keep these two people separate and stop suggesting the pair",
      };
    await actor.db
      .update(duplicateReviews)
      .set({ status: "kept_separate", decidedBy: actor.userId, decidedAt: new Date() })
      .where(eq(duplicateReviews.id, r.id));
    await audit(actor, "candidate.duplicate_kept_separate", "candidate", r.candidateId, undefined, {
      other: r.matchId,
    });
    return { dry_run: false, status: "kept_separate" };
  }
  // by default the older record survives: it has the history
  const survivor = d.survivorId ?? r.matchId;
  if (![r.candidateId, r.matchId].includes(survivor))
    throw E.invalid("The survivor must be one of the two people");
  const other = survivor === r.candidateId ? r.matchId : r.candidateId;
  const res = await mergeCandidates(actor, survivor, other, { dryRun });
  return res;
}

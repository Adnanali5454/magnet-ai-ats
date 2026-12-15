/** Manipulation attempt flags (plan 9.6): list for a candidate or for everyone, and the recruiter's decision. A flag never changes a score or a stage. */
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { injectionFlags, candidates } from "../db/schema";
import { loadVisibleCandidate } from "../ats/candidates";
import { parseOrInvalid } from "./validate";
import { maskIdentityRows } from "../screening/blind";
import { E, audit, has, uuidOr404, type Actor } from "../ats/ctx";

export function flagView(f: typeof injectionFlags.$inferSelect) {
  return {
    id: f.id,
    candidate_id: f.candidateId,
    item_id: f.itemId,
    kind: f.kind,
    channel: f.channel,
    severity: f.severity,
    pattern_id: f.patternId,
    excerpt: f.excerpt,
    page: f.page,
    detector: f.detector,
    status: f.status,
    decided_at: f.decidedAt?.toISOString() ?? null,
    note: f.note,
    created_at: f.createdAt.toISOString(),
  };
}

const viewers = ["magnet_admin", "recruiter", "coordinator", "hiring_manager"] as const;

export async function candidateFlags(actor: Actor, candidateId: string) {
  if (!has(actor, ...viewers)) return [];
  const c = await loadVisibleCandidate(actor, candidateId);
  const rows = await actor.db
    .select()
    .from(injectionFlags)
    .where(
      and(eq(injectionFlags.candidateId, c.id), eq(injectionFlags.workspaceId, actor.workspaceId)),
    )
    .orderBy(desc(injectionFlags.createdAt));
  return rows.map(flagView);
}

export async function listFlags(actor: Actor, opts: { status?: string; limit?: number } = {}) {
  if (!has(actor, "magnet_admin", "recruiter", "coordinator")) throw E.forbidden();
  const rows = await actor.db
    .select({ f: injectionFlags, name: candidates.fullName })
    .from(injectionFlags)
    .leftJoin(candidates, eq(candidates.id, injectionFlags.candidateId))
    .where(
      and(
        eq(injectionFlags.workspaceId, actor.workspaceId),
        opts.status ? eq(injectionFlags.status, opts.status) : sql`true`,
      ),
    )
    .orderBy(desc(injectionFlags.createdAt))
    .limit(Math.min(opts.limit ?? 100, 500));
  return maskIdentityRows(
    actor.db,
    actor,
    rows.map((r) => ({ ...flagView(r.f), candidate_name: r.name as string | null })),
    (r) => ({ candidateId: r.candidate_id }),
    (r, alias) => ({ ...r, candidate_name: alias }),
  );
}

export const FlagDecision = z.object({
  status: z.enum(["dismissed", "confirmed"]),
  note: z.string().max(500).optional(),
});
export async function decideFlag(
  actor: Actor,
  id: string,
  raw: z.input<typeof FlagDecision>,
  dryRun = false,
) {
  if (!has(actor, "magnet_admin", "recruiter"))
    throw E.forbidden("Only a recruiter or admin can decide on a flag");
  const d = parseOrInvalid(FlagDecision, raw);
  const [f] = await actor.db
    .select()
    .from(injectionFlags)
    .where(
      and(
        eq(injectionFlags.id, uuidOr404(id, "flag")),
        eq(injectionFlags.workspaceId, actor.workspaceId),
      ),
    );
  if (!f) throw E.notFound("No such flag");
  if (f.candidateId) await loadVisibleCandidate(actor, f.candidateId);
  if (dryRun) return { dry_run: true, would: `mark this flag ${d.status}` };
  await actor.db
    .update(injectionFlags)
    .set({ status: d.status, note: d.note ?? null, decidedBy: actor.userId, decidedAt: new Date() })
    .where(eq(injectionFlags.id, f.id));
  await audit(
    actor,
    `intake.flag_${d.status}`,
    "injection_flag",
    f.id,
    { status: f.status },
    { status: d.status, candidate_id: f.candidateId },
  );
  return { dry_run: false, id: f.id, status: d.status };
}

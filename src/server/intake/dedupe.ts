/**
 * Duplicate detection (plan 7.3): email, phone and LinkedIn URL through the blind indexes, then fuzzy name plus current company.
 * Email is treated as the same person (the new application attaches to the existing record). Phone, link and fuzzy matches create a
 * review for a recruiter: merge, or keep separate. One person, many applications.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { candidateIdentities, candidates, duplicateReviews } from "../db/schema";
import { blindIndex } from "../ats/pii";

export type MatchKind = "email" | "phone" | "link" | "name_company";
export interface DuplicateProbe {
  emails?: string[];
  phones?: string[];
  links?: string[];
  fullName?: string | null;
  company?: string | null;
}
export interface Match {
  candidateId: string;
  fullName: string;
  matchedOn: MatchKind[];
  confidence: number;
}

const strip = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
export function normName(s: string): string {
  return strip(s)
    .replace(/[^\p{L}\p{N} ]+/gu, " ")
    .replace(/\b(mr|mrs|ms|dr|shri|smt)\b/g, "")
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(" ");
}
export function normCompany(s: string): string {
  return strip(s)
    .replace(/[^\p{L}\p{N} ]+/gu, " ")
    .replace(
      /\b(pvt|private|ltd|limited|llp|inc|corp|co|company|technologies|technology|tech|solutions|software|india|services|the)\b/g,
      "",
    )
    .replace(/\s+/g, " ")
    .trim();
}
/** Similarity 0..1 of two names, word order ignored (Levenshtein on the sorted words; a missing middle name costs little). */
export function nameSimilarity(a: string, b: string): number {
  const x = normName(a);
  const y = normName(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const tx = x.split(" ");
  const ty = y.split(" ");
  const [short, long] = tx.length <= ty.length ? [tx, ty] : [ty, tx];
  if (short.length >= 2 && short.every((w) => long.includes(w))) return 0.94; // same first and last name, extra middle name
  const d = lev(x, y);
  return 1 - d / Math.max(x.length, y.length);
}
function lev(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let last = prev[0];
    prev[0] = i;
    for (let j = 1; j <= n; j++) {
      const t = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, last + (a[i - 1] === b[j - 1] ? 0 : 1));
      last = t;
    }
  }
  return prev[n];
}

export const NAME_COMPANY_MIN = 0.9;

export async function findMatches(
  db: Db,
  workspaceId: string,
  probe: DuplicateProbe,
  excludeId?: string,
): Promise<Match[]> {
  const idx: { kind: "email" | "phone" | "link"; v: string }[] = [
    ...(probe.emails ?? []).map((e) => ({ kind: "email" as const, v: blindIndex("email", e) })),
    ...(probe.phones ?? []).map((p) => ({ kind: "phone" as const, v: blindIndex("phone", p) })),
    ...(probe.links ?? [])
      .filter((l) => /linkedin\.com\/(in|pub)\//i.test(l))
      .map((l) => ({ kind: "link" as const, v: blindIndex("link", l) })),
  ];
  const found = new Map<string, Match>();
  const add = (id: string, name: string, kind: MatchKind, conf: number) => {
    if (id === excludeId) return;
    const m = found.get(id) ?? { candidateId: id, fullName: name, matchedOn: [], confidence: 0 };
    if (!m.matchedOn.includes(kind)) m.matchedOn.push(kind);
    m.confidence = Math.max(m.confidence, conf);
    found.set(id, m);
  };
  if (idx.length) {
    const rows = await db
      .select({ id: candidates.id, name: candidates.fullName, kind: candidateIdentities.kind })
      .from(candidateIdentities)
      .innerJoin(candidates, eq(candidates.id, candidateIdentities.candidateId))
      .where(
        and(
          eq(candidateIdentities.workspaceId, workspaceId),
          sql`${candidates.status} <> 'merged'`,
          sql`(${sql.join(
            idx.map(
              (i) =>
                sql`(${candidateIdentities.kind} = ${i.kind} and ${candidateIdentities.valueIdx} = ${i.v})`,
            ),
            sql` or `,
          )})`,
        ),
      );
    for (const r of rows) add(r.id, r.name, r.kind as MatchKind, r.kind === "email" ? 1 : 0.95);
  }
  if (probe.fullName && probe.company) {
    const co = normCompany(probe.company);
    const first = co.split(" ")[0];
    if (first && first.length >= 3) {
      const rows = await db
        .select({
          id: candidates.id,
          name: candidates.fullName,
          company: candidates.currentCompany,
        })
        .from(candidates)
        .where(
          and(
            eq(candidates.workspaceId, workspaceId),
            sql`${candidates.status} not in ('merged','anonymised')`,
            sql`lower(${candidates.currentCompany}) like ${first + "%"}`,
          ),
        )
        .limit(300);
      for (const r of rows) {
        if (!r.company || normCompany(r.company) !== co) continue;
        const sim = nameSimilarity(probe.fullName, r.name);
        if (sim >= NAME_COMPANY_MIN)
          add(r.id, r.name, "name_company", Math.round((0.6 + sim * 0.3) * 100) / 100);
      }
    }
  }
  return [...found.values()].sort((a, b) => b.confidence - a.confidence);
}

/** Record a review for a probable duplicate. Safe to call again for the same pair. */
export async function openReview(
  db: Db,
  workspaceId: string,
  candidateId: string,
  m: Match,
): Promise<void> {
  if (candidateId === m.candidateId) return;
  const [a, b] = [candidateId, m.candidateId];
  const existing = await db
    .select({ id: duplicateReviews.id })
    .from(duplicateReviews)
    .where(
      and(inArray(duplicateReviews.candidateId, [a, b]), inArray(duplicateReviews.matchId, [a, b])),
    );
  if (existing.length) return;
  await db
    .insert(duplicateReviews)
    .values({
      workspaceId,
      candidateId: a,
      matchId: b,
      matchedOn: m.matchedOn,
      confidence: m.confidence,
    })
    .onConflictDoNothing();
}

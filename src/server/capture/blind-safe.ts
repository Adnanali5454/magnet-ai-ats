/**
 * Capture screens and replies are read by many people, and an event's reason or note can carry a candidate's name ("Already in Magnet as
 * ..."). For a candidate in a blind-mode job the name is swapped for the stored alias (nobody's reveal counts: the text may be kept or shared).
 */
import { inArray } from "drizzle-orm";
import type { Db } from "../db/client";
import { candidates } from "../db/schema";
import { aliasOf, blindedCandidates, maskNameInText } from "../screening/blind";

/** candidate id -> { name, alias } for the blinded ones among the ids. */
async function blindNames(db: Db, ids: (string | null | undefined)[]) {
  const want = [...new Set(ids.filter((i): i is string => !!i))];
  const out = new Map<string, { name: string; alias: string }>();
  if (!want.length) return out;
  const blinded = await blindedCandidates(db, { userId: null }, want);
  if (!blinded.size) return out;
  const rows = await db
    .select({ id: candidates.id, name: candidates.fullName })
    .from(candidates)
    .where(inArray(candidates.id, [...blinded.keys()]));
  for (const r of rows)
    if (r.name) out.set(r.id, { name: r.name, alias: aliasOf(blinded.get(r.id)!.applicationId) });
  return out;
}

const swap = (text: string | null | undefined, n?: { name: string; alias: string }) =>
  text && n ? maskNameInText(text, n.name, n.alias) : text;

/** Event views (ledger.eventView) with the real name of a blind-job candidate replaced in every free text field. */
export async function blindSafeEvents<
  V extends {
    candidate_id: string | null;
    last_error: string | null;
    result: { reason?: unknown; note?: unknown };
  },
>(db: Db, views: V[]): Promise<V[]> {
  const names = await blindNames(
    db,
    views.map((v) => v.candidate_id),
  );
  if (!names.size) return views;
  return views.map((v) => {
    const n = v.candidate_id ? names.get(v.candidate_id) : undefined;
    if (!n) return v;
    return {
      ...v,
      last_error: swap(v.last_error, n) ?? null,
      result: {
        ...v.result,
        reason: typeof v.result.reason === "string" ? swap(v.result.reason, n) : v.result.reason,
        note: typeof v.result.note === "string" ? swap(v.result.note, n) : v.result.note,
      },
    };
  });
}

/** Free text about one candidate (a paste result note). */
export async function blindSafeNotes<T extends { candidate_id: string | null; note: unknown }>(
  db: Db,
  rows: T[],
): Promise<T[]> {
  const names = await blindNames(
    db,
    rows.map((r) => r.candidate_id),
  );
  if (!names.size) return rows;
  return rows.map((r) => {
    const n = r.candidate_id ? names.get(r.candidate_id) : undefined;
    return n && typeof r.note === "string" ? { ...r, note: swap(r.note, n) } : r;
  });
}

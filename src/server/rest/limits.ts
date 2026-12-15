/** Fixed-window rate limit per key (per process). Fine for one web container; move to the database when there are several. */
const windows = new Map<string, { start: number; count: number }>();

export function rateLimit(
  id: string,
  perMinute: number,
  now = Date.now(),
): { ok: boolean; remaining: number; resetSec: number } {
  const w = windows.get(id);
  if (!w || now - w.start >= 60_000) {
    windows.set(id, { start: now, count: 1 });
    if (windows.size > 5000)
      for (const [k, v] of windows) if (now - v.start >= 60_000) windows.delete(k);
    return { ok: true, remaining: perMinute - 1, resetSec: 60 };
  }
  w.count += 1;
  return {
    ok: w.count <= perMinute,
    remaining: Math.max(0, perMinute - w.count),
    resetSec: Math.ceil((60_000 - (now - w.start)) / 1000),
  };
}
export const resetRateLimits = () => windows.clear();

export interface Page<T> {
  data: T[];
  next_cursor: string | null;
}

export const encodeCursor = (id: string) =>
  Buffer.from(JSON.stringify({ id })).toString("base64url");
export function decodeCursor(c: string | undefined | null): string | null {
  if (!c) return null;
  try {
    const v = JSON.parse(Buffer.from(c, "base64url").toString("utf8")) as { id?: unknown };
    return typeof v.id === "string" && /^[0-9a-f-]{36}$/.test(v.id) ? v.id : null;
  } catch {
    return null;
  }
}
/** Rows must be fetched ordered by id with limit+1 rows after the cursor. */
export function toPage<T extends { id: string }>(rows: T[], limit: number): Page<T> {
  const data = rows.slice(0, limit);
  return { data, next_cursor: rows.length > limit ? encodeCursor(data[data.length - 1].id) : null };
}

/**
 * Slot computation (pure, no database): working hours in each person's own time zone, buffers around other events, daily and weekly
 * load limits, panel overlap (every required person) and round robin over a pool. All instants are epoch milliseconds in UTC.
 * Daylight saving is handled by the Intl based helpers in calendar/tz.ts; IST has none.
 */
import { dayKey, localParts, weekStart, zonedToUtc, DEFAULT_TZ } from "../calendar/tz";

export type WorkingHours = Partial<
  Record<"mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun", [string, string][]>
>;
export const DEFAULT_WORKING_HOURS: WorkingHours = {
  mon: [
    ["10:00", "13:00"],
    ["14:00", "18:00"],
  ],
  tue: [
    ["10:00", "13:00"],
    ["14:00", "18:00"],
  ],
  wed: [
    ["10:00", "13:00"],
    ["14:00", "18:00"],
  ],
  thu: [
    ["10:00", "13:00"],
    ["14:00", "18:00"],
  ],
  fri: [
    ["10:00", "13:00"],
    ["14:00", "18:00"],
  ],
};

export interface Interval {
  start: number;
  end: number;
}
export interface Person {
  id: string;
  tz: string;
  workingHours: WorkingHours;
  bufferBeforeMin: number;
  bufferAfterMin: number;
  maxPerDay: number;
  maxPerWeek: number;
  /** calendar busy blocks (any event) */
  busy: Interval[];
  /** this person's interviews in Magnet (they also count toward the load limits and block time) */
  interviews: Interval[];
  /** for round robin tie breaks: when they were last assigned (ms) */
  lastAssignedAt?: number | null;
}

const MIN = 60_000;
const hm = (s: string): [number, number] => {
  const [h, m] = s.split(":").map(Number);
  return [h, m || 0];
};

export function parseWorkingHours(v: unknown): WorkingHours {
  const out: WorkingHours = {};
  if (!v || typeof v !== "object") return out;
  for (const k of ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const) {
    const arr = (v as Record<string, unknown>)[k];
    if (!Array.isArray(arr)) continue;
    const ws: [string, string][] = [];
    for (const w of arr) {
      if (
        Array.isArray(w) &&
        typeof w[0] === "string" &&
        typeof w[1] === "string" &&
        /^\d{1,2}:\d{2}$/.test(w[0]) &&
        /^\d{1,2}:\d{2}$/.test(w[1])
      )
        ws.push([w[0], w[1]]);
    }
    if (ws.length) out[k] = ws;
  }
  return out;
}

/** True when [s,e] lies fully inside one working window of the person's local day. */
export function insideWorkingHours(p: Person, s: number, e: number): boolean {
  const a = localParts(s, p.tz);
  const windows = p.workingHours[a.weekday];
  if (!windows) return false;
  for (const [from, to] of windows) {
    const [fh, fm] = hm(from);
    const [th, tm] = hm(to);
    const ws = zonedToUtc(a.year, a.month, a.day, fh, fm, p.tz);
    const we = zonedToUtc(a.year, a.month, a.day, th, tm, p.tz);
    if (s >= ws && e <= we) return true;
  }
  return false;
}

const overlaps = (a: Interval, s: number, e: number) => a.start < e && a.end > s;

/** Why a person cannot take [s,e], or null when they can. */
export function conflictReason(
  p: Person,
  s: number,
  e: number,
): "outside_hours" | "busy" | "buffer" | "day_limit" | "week_limit" | null {
  if (!insideWorkingHours(p, s, e)) return "outside_hours";
  for (const b of [...p.busy, ...p.interviews]) if (overlaps(b, s, e)) return "busy";
  const bs = s - p.bufferBeforeMin * MIN;
  const be = e + p.bufferAfterMin * MIN;
  for (const b of [...p.busy, ...p.interviews]) if (overlaps(b, bs, be)) return "buffer";
  const day = dayKey(s, p.tz);
  const dayCount = p.interviews.filter((i) => dayKey(i.start, p.tz) === day).length;
  if (dayCount >= p.maxPerDay) return "day_limit";
  const wk = weekStart(s, p.tz);
  const weekCount = p.interviews.filter((i) => weekStart(i.start, p.tz) === wk).length;
  if (weekCount >= p.maxPerWeek) return "week_limit";
  return null;
}
export const isFree = (p: Person, s: number, e: number) => conflictReason(p, s, e) === null;

export interface FindInput {
  from: number;
  to: number;
  durationMin: number;
  stepMin?: number;
  minNoticeMin?: number;
  now?: number;
  /** every one of these must be free */
  required: Person[];
  /** round robin: `poolSize` of these are chosen per slot */
  pool?: Person[];
  poolSize?: number;
  /** time zone that decides the grid alignment (the lead's); IST by default */
  gridTz?: string;
  /** cap on slots returned */
  limit?: number;
}
export interface Slot {
  start: number;
  end: number;
  /** required people plus the pool members chosen for this slot */
  userIds: string[];
  poolUserIds: string[];
}

const load = (p: Person, s: number) => {
  const wk = weekStart(s, p.tz);
  return p.interviews.filter((i) => weekStart(i.start, p.tz) === wk).length;
};

export function findSlots(input: FindInput): Slot[] {
  const step = Math.max(5, input.stepMin ?? 30);
  const dur = input.durationMin * MIN;
  const now = input.now ?? Date.now();
  const earliest = Math.max(input.from, now + (input.minNoticeMin ?? 0) * MIN);
  const poolSize = input.pool?.length ? Math.max(1, input.poolSize ?? 1) : 0;
  const tz = input.gridTz ?? input.required[0]?.tz ?? DEFAULT_TZ;
  // align the grid to the local clock of the lead
  // (whole minutes, then forward to the next local :00 / :15 / :30 line, so booking accepts every slot we show)
  const align = step <= 60 ? step : 60;
  const first = Math.ceil(earliest / MIN) * MIN;
  let t = first + ((align - (localParts(first, tz).minute % align)) % align) * MIN;
  const out: Slot[] = [];
  const limit = input.limit ?? 500;
  for (; t + dur <= input.to && out.length < limit; t += step * MIN) {
    if (!input.required.every((p) => isFree(p, t, t + dur))) continue;
    let chosen: Person[] = [];
    if (poolSize) {
      const free = (input.pool ?? []).filter((p) => isFree(p, t, t + dur));
      if (free.length < poolSize) continue;
      chosen = [...free]
        .sort(
          (a, b) =>
            load(a, t) - load(b, t) ||
            (a.lastAssignedAt ?? 0) - (b.lastAssignedAt ?? 0) ||
            a.id.localeCompare(b.id),
        )
        .slice(0, poolSize);
    }
    out.push({
      start: t,
      end: t + dur,
      userIds: [...input.required.map((p) => p.id), ...chosen.map((p) => p.id)],
      poolUserIds: chosen.map((p) => p.id),
    });
  }
  return out;
}

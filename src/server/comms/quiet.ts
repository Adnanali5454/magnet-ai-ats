/** Quiet hours: outreach waits for the end of the window in the given time zone. Transactional messages are never held. */
export interface QuietHours {
  enabled: boolean;
  start: string; // HH:MM
  end: string; // HH:MM
  timezone: string;
}
const mins = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};
function localMinutes(at: Date, timeZone: string): { m: number; s: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const g = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return { m: g("hour") * 60 + g("minute"), s: g("second") };
}
export function inQuietHours(at: Date, q: QuietHours): boolean {
  if (!q.enabled) return false;
  const { m } = localMinutes(at, q.timezone);
  const a = mins(q.start);
  const b = mins(q.end);
  if (a === b) return false;
  return a < b ? m >= a && m < b : m >= a || m < b;
}
/** The first moment outreach may go: `at` itself when it is allowed, otherwise the end of the window. */
export function nextAllowed(at: Date, q: QuietHours): Date {
  if (!inQuietHours(at, q)) return at;
  const { m, s } = localMinutes(at, q.timezone);
  const end = mins(q.end);
  const wait = (end > m ? end - m : 1440 - m + end) * 60 - s;
  return new Date(at.getTime() + wait * 1000);
}

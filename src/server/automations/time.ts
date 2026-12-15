/** Clock helpers for waits, quiet hours and the daily cap. */

export function waitUntil(
  d: { amount?: number; unit?: string; untilTime?: string; tz?: string },
  from: Date,
): Date {
  if (d.untilTime) {
    const tz = d.tz || "Asia/Kolkata";
    const [h, m] = d.untilTime.split(":").map(Number);
    for (let add = 0; add < 3; add++) {
      const day = new Date(from.getTime() + add * 86_400_000);
      const ymd = new Intl.DateTimeFormat("en-CA", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(day);
      const guess = zonedToUtc(ymd, h, m, tz);
      if (guess.getTime() > from.getTime()) return guess;
    }
  }
  const mult = d.unit === "days" ? 86_400_000 : d.unit === "minutes" ? 60_000 : 3_600_000;
  return new Date(from.getTime() + (d.amount ?? 1) * mult);
}

/** Wall clock time in a zone to a UTC Date (works for zones with a fixed or changing offset because it re-checks once). */
export function zonedToUtc(ymd: string, h: number, m: number, tz: string): Date {
  const [Y, M, D] = ymd.split("-").map(Number);
  let t = Date.UTC(Y, M - 1, D, h, m);
  for (let i = 0; i < 2; i++) {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(new Date(t));
    const g = (k: string) => Number(parts.find((p) => p.type === k)?.value);
    const asUtc = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour") % 24, g("minute"));
    t += Date.UTC(Y, M - 1, D, h, m) - asUtc;
  }
  return new Date(t);
}

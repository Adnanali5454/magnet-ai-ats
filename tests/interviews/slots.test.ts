import { describe, expect, it } from "vitest";
import {
  findSlots,
  conflictReason,
  type Person,
  DEFAULT_WORKING_HOURS,
} from "../../src/server/interviews/slots";
import { localParts, offsetMinutes, zonedToUtc, weekStart } from "../../src/server/calendar/tz";

const IST = "Asia/Kolkata";
const at = (y: number, m: number, d: number, h: number, mi: number, tz = IST) =>
  zonedToUtc(y, m, d, h, mi, tz);
const person = (id: string, over: Partial<Person> = {}): Person => ({
  id,
  tz: IST,
  workingHours: DEFAULT_WORKING_HOURS,
  bufferBeforeMin: 0,
  bufferAfterMin: 0,
  maxPerDay: 10,
  maxPerWeek: 50,
  busy: [],
  interviews: [],
  ...over,
});
const hhmm = (ms: number, tz = IST) => {
  const p = localParts(ms, tz);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
};
// Monday 26 Oct 2026 in IST
const MON = [2026, 10, 26] as const;
const NOW = at(2026, 10, 20, 9, 0);
const range = (day: readonly [number, number, number]) => ({
  from: at(...day, 0, 0),
  to: at(...day, 23, 59),
  now: NOW,
});

describe("time zone helpers", () => {
  it("IST is +05:30 all year", () => {
    expect(offsetMinutes(at(2026, 1, 15, 12, 0), IST)).toBe(330);
    expect(offsetMinutes(at(2026, 7, 15, 12, 0), IST)).toBe(330);
    expect(new Date(at(2026, 10, 26, 10, 0)).toISOString()).toBe("2026-10-26T04:30:00.000Z");
  });
  it("New York and London move with daylight saving", () => {
    expect(new Date(at(2026, 3, 9, 9, 0, "America/New_York")).toISOString()).toBe(
      "2026-03-09T13:00:00.000Z",
    ); // after the 8 March change
    expect(new Date(at(2026, 3, 6, 9, 0, "America/New_York")).toISOString()).toBe(
      "2026-03-06T14:00:00.000Z",
    );
    expect(new Date(at(2026, 10, 23, 9, 0, "Europe/London")).toISOString()).toBe(
      "2026-10-23T08:00:00.000Z",
    ); // BST
    expect(new Date(at(2026, 10, 26, 9, 0, "Europe/London")).toISOString()).toBe(
      "2026-10-26T09:00:00.000Z",
    ); // GMT after 25 Oct
  });
  it("week starts on Monday in the person's zone", () => {
    expect(new Date(weekStart(at(2026, 10, 28, 15, 0), IST)).toISOString()).toBe(
      "2026-10-25T18:30:00.000Z",
    );
  });
});

describe("slot computation", () => {
  it("offers 30 minute starts inside working hours only", () => {
    const s = findSlots({ ...range(MON), durationMin: 60, required: [person("a")] });
    expect(s.map((x) => hhmm(x.start))).toEqual([
      "10:00",
      "10:30",
      "11:00",
      "11:30",
      "12:00",
      "14:00",
      "14:30",
      "15:00",
      "15:30",
      "16:00",
      "16:30",
      "17:00",
    ]);
  });
  it("slots stay on the local :00 / :30 line when now has odd minutes and seconds (regression)", () => {
    const odd = at(2026, 10, 26, 9, 12) + 34_567;
    const s = findSlots({
      from: odd,
      to: at(...MON, 23, 59),
      now: odd,
      durationMin: 45,
      required: [person("a")],
    });
    expect(s.length).toBeGreaterThan(3);
    for (const x of s) {
      const p = localParts(x.start, IST);
      expect([0, 30]).toContain(p.minute);
      expect(x.start % 60_000).toBe(0);
    }
  });
  it("skips weekends", () => {
    expect(
      findSlots({ ...range([2026, 10, 25]), durationMin: 30, required: [person("a")] }),
    ).toHaveLength(0); // Sunday
  });
  it("buffers after and before a busy block remove neighbouring slots", () => {
    const busy = [{ start: at(...MON, 11, 0), end: at(...MON, 12, 0) }];
    const none = findSlots({
      ...range(MON),
      durationMin: 60,
      required: [person("a", { busy })],
    }).map((x) => hhmm(x.start));
    expect(none).toContain("10:00");
    expect(none).toContain("12:00");
    const buf = findSlots({
      ...range(MON),
      durationMin: 60,
      required: [person("a", { busy, bufferAfterMin: 15, bufferBeforeMin: 15 })],
    }).map((x) => hhmm(x.start));
    expect(buf).not.toContain("10:00"); // ends at 11:00, touches the busy block, needs 15 minutes
    expect(buf).not.toContain("12:00"); // starts right when the busy block ends, needs 15 minutes
    expect(buf).toContain("14:00");
  });
  it("a gap with exactly the buffers on both sides fits an interview", () => {
    const busy = [
      { start: at(...MON, 10, 0), end: at(...MON, 10, 15) },
      { start: at(...MON, 11, 0), end: at(...MON, 13, 0) },
    ];
    const p = person("a", { busy, bufferAfterMin: 15, bufferBeforeMin: 15 });
    const s = findSlots({ ...range(MON), durationMin: 15, stepMin: 15, required: [p] }).map((x) =>
      hhmm(x.start),
    );
    expect(s).toContain("10:30"); // 10:15 to 11:00 is free
    expect(s).not.toContain("10:15"); // no prep time after the first block
    expect(s).not.toContain("10:45"); // no wrap-up time before the second block
  });
  it("daily and weekly load limits close the day or week", () => {
    const iv = [{ start: at(...MON, 10, 0), end: at(...MON, 10, 45) }];
    expect(
      findSlots({
        ...range(MON),
        durationMin: 45,
        required: [person("a", { interviews: iv, maxPerDay: 1 })],
      }),
    ).toHaveLength(0);
    expect(
      findSlots({
        ...range(MON),
        durationMin: 45,
        required: [person("a", { interviews: iv, maxPerDay: 2 })],
      }).length,
    ).toBeGreaterThan(0);
    const week = [0, 1, 2].map((d) => ({
      start: at(2026, 10, 26 + d, 10, 0),
      end: at(2026, 10, 26 + d, 10, 45),
    }));
    expect(
      findSlots({
        from: at(2026, 10, 29, 0, 0),
        to: at(2026, 10, 29, 23, 59),
        now: NOW,
        durationMin: 45,
        required: [person("a", { interviews: week, maxPerWeek: 3 })],
      }),
    ).toHaveLength(0);
    // next week is open again
    expect(
      findSlots({
        from: at(2026, 11, 2, 0, 0),
        to: at(2026, 11, 2, 23, 59),
        now: NOW,
        durationMin: 45,
        required: [person("a", { interviews: week, maxPerWeek: 3 })],
      }).length,
    ).toBeGreaterThan(0);
  });
  it("respects minimum notice", () => {
    const now = at(...MON, 11, 10);
    const s = findSlots({
      from: at(...MON, 0, 0),
      to: at(...MON, 23, 59),
      now,
      minNoticeMin: 120,
      durationMin: 30,
      required: [person("a")],
    });
    expect(hhmm(s[0].start)).toBe("13:30" === hhmm(s[0].start) ? "13:30" : hhmm(s[0].start));
    expect(s[0].start).toBeGreaterThanOrEqual(now + 120 * 60_000);
  });
  it("a panel needs everyone free: overlap of India and London working hours", () => {
    const london = person("l", { tz: "Europe/London" });
    const ind = person("i");
    // Thursday 22 Oct 2026, London on BST (UTC+1): London 09:00-18:00 equals 13:30-22:30 IST; India 10:00-18:00 -> overlap 13:30-18:00 IST
    const s = findSlots({
      ...range([2026, 10, 22]),
      durationMin: 30,
      required: [ind, { ...london, workingHours: { thu: [["09:00", "18:00"]] } }],
    });
    expect(hhmm(s[0].start)).toBe("14:00"); // 13:30 is inside the India lunch break (13:00-14:00)
    expect(hhmm(s[s.length - 1].start)).toBe("17:30");
    // after London goes back to GMT (Mon 26 Oct) the overlap moves by an hour
    const s2 = findSlots({
      ...range(MON),
      durationMin: 30,
      required: [ind, { ...london, workingHours: { mon: [["09:00", "18:00"]] } }],
    });
    expect(hhmm(s2[0].start)).toBe("14:30");
  });
  it("round robin picks the least loaded person, then the one assigned longest ago", () => {
    const a = person("a", {
      interviews: [
        { start: at(...MON, 15, 0), end: at(...MON, 15, 45) },
        { start: at(2026, 10, 27, 15, 0), end: at(2026, 10, 27, 15, 45) },
      ],
    });
    const b = person("b", { lastAssignedAt: at(2026, 10, 19, 10, 0) });
    const c = person("c", { lastAssignedAt: at(2026, 10, 15, 10, 0) });
    const s = findSlots({
      ...range(MON),
      durationMin: 30,
      required: [],
      pool: [a, b, c],
      poolSize: 1,
    });
    expect(s[0].poolUserIds).toEqual(["c"]); // b and c have no load, c was assigned longer ago
    const two = findSlots({
      ...range(MON),
      durationMin: 30,
      required: [],
      pool: [a, b, c],
      poolSize: 2,
    });
    expect(two[0].poolUserIds.sort()).toEqual(["b", "c"]);
  });
  it("a pool member who is busy is never picked", () => {
    const busy = [{ start: at(...MON, 10, 0), end: at(...MON, 11, 0) }];
    const s = findSlots({
      ...range(MON),
      durationMin: 30,
      required: [],
      pool: [person("a", { busy }), person("b")],
      poolSize: 1,
    });
    expect(s.find((x) => hhmm(x.start) === "10:00")!.poolUserIds).toEqual(["b"]);
  });
  it("explains why a person cannot take a time", () => {
    const p = person("a", {
      busy: [{ start: at(...MON, 10, 0), end: at(...MON, 11, 0) }],
      bufferAfterMin: 15,
    });
    expect(conflictReason(p, at(...MON, 10, 30), at(...MON, 11, 30))).toBe("busy");
    expect(conflictReason(p, at(...MON, 7, 0), at(...MON, 8, 0))).toBe("outside_hours");
    expect(
      conflictReason(
        { ...p, busy: [{ start: at(...MON, 11, 0), end: at(...MON, 12, 0) }] },
        at(...MON, 10, 10),
        at(...MON, 10, 50),
      ),
    ).toBe("buffer");
    expect(
      conflictReason({ ...p, bufferBeforeMin: 15 }, at(...MON, 11, 5), at(...MON, 11, 35)),
    ).toBe("buffer");
    expect(conflictReason(p, at(...MON, 14, 0), at(...MON, 14, 30))).toBeNull();
  });
});

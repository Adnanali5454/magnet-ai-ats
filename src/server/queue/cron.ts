/** 5 field cron helpers: validation, plain words and the next run times. Pure; the time zone defaults to India. */
import { CronExpressionParser } from "cron-parser";
import cronstrue from "cronstrue";

export const DEFAULT_TZ = "Asia/Kolkata";

export function tzLabel(tz: string): string {
  if (tz === "Asia/Kolkata" || tz === "Asia/Calcutta") return "IST";
  if (tz === "UTC" || tz === "Etc/UTC") return "UTC";
  return tz;
}

/** Throws a plain Error when the expression is not a valid 5 field cron or the time zone is unknown. */
export function validateCron(expr: string, tz: string = DEFAULT_TZ): void {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) {
    throw new Error("A schedule needs 5 parts: minute hour day-of-month month day-of-week");
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    throw new Error(`Unknown time zone: ${tz}`);
  }
  try {
    CronExpressionParser.parse(expr.trim(), { tz });
  } catch (e) {
    throw new Error(`Not a valid schedule: ${e instanceof Error ? e.message : String(e)}`);
  }
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const num = /^\d+$/;
const hhmm = (h: string, m: string) => `${Number(h)}:${m.padStart(2, "0")}`;

/** "0 9 * * 1-5" -> "Every weekday at 9:00 IST". Falls back to a generic description for unusual expressions. */
export function describeCron(expr: string, tz: string = DEFAULT_TZ): string {
  const [m, h, dom, mon, dow] = expr.trim().split(/\s+/);
  const zone = tzLabel(tz);
  if (m === undefined || dow === undefined) return expr;
  const timed = num.test(m) && num.test(h);
  if (timed && mon === "*" && dom === "*") {
    const at = `${hhmm(h, m)} ${zone}`;
    if (dow === "*") return `Every day at ${at}`;
    if (dow === "1-5") return `Every weekday at ${at}`;
    if (dow === "0,6" || dow === "6,0") return `Every weekend day at ${at}`;
    if (num.test(dow) && Number(dow) <= 7) return `Every ${DAYS[Number(dow) % 7]} at ${at}`;
  }
  if (timed && mon === "*" && num.test(dom) && dow === "*") {
    return `On day ${dom} of every month at ${hhmm(h, m)} ${zone}`;
  }
  if (h === "*" && dom === "*" && mon === "*" && dow === "*") {
    if (m === "*") return "Every minute";
    const step = /^\*\/(\d+)$/.exec(m);
    if (step) return `Every ${step[1]} minutes`;
    if (num.test(m)) return m === "0" ? "Every hour" : `Every hour at ${m} minutes past`;
  }
  const hourStep = /^\*\/(\d+)$/.exec(h);
  if (hourStep && num.test(m) && dom === "*" && mon === "*" && dow === "*") {
    return `Every ${hourStep[1]} hours at ${m} minutes past`;
  }
  try {
    return `${cronstrue.toString(expr.trim(), { use24HourTimeFormat: true })} (${zone})`;
  } catch {
    return `${expr} (${zone})`;
  }
}

/** The next `count` run times after `from`. */
export function nextRuns(
  expr: string,
  tz: string = DEFAULT_TZ,
  count = 1,
  from: Date = new Date(),
): Date[] {
  const it = CronExpressionParser.parse(expr.trim(), { tz, currentDate: from });
  const out: Date[] = [];
  for (let i = 0; i < count; i++) out.push(it.next().toDate());
  return out;
}

/**
 * Public doors of interview self-scheduling and walk-in check-in. No login: the unguessable token in the path is the key and it finds exactly one
 * interview (or one drive). Every route is rate limited per client address and per token; answers never carry contact details or scores.
 */
import { getDb } from "../db/client";
import { AtsError } from "../ats/ctx";
import { hit } from "../careers/guards";
import { publicDrive, publicCheckin } from "../interviews/drives";
import { publicRoomConsent } from "../transcripts/consent";
import { publicBook, publicCancel, publicInfo, publicSlots } from "../interviews/public";
import { log } from "../log";
import { clientIp, json } from "./http";

const WINDOW = 10 * 60_000;
const num = (n: string, d: number) => (Number(process.env[n]) > 0 ? Number(process.env[n]) : d);
const limits = () => ({
  readPerIp: num("INTERVIEW_PUBLIC_READ_PER_IP", 90),
  writePerIp: num("INTERVIEW_PUBLIC_WRITE_PER_IP", 20),
  writePerToken: num("INTERVIEW_PUBLIC_WRITE_PER_TOKEN", 12),
  checkinPerIp: num("INTERVIEW_CHECKIN_PER_IP", 30),
  checkinPerToken: num("INTERVIEW_CHECKIN_PER_DRIVE", 240),
  /** wrong answers allowed for one queue number, and for the whole drive, before a lockout */
  checkinFailsPerNumber: num("INTERVIEW_CHECKIN_FAILS_PER_NUMBER", 5),
  checkinFailsPerDrive: num("INTERVIEW_CHECKIN_FAILS_PER_DRIVE", 40),
});
const LOCKOUT = 15 * 60_000;
const fails = new Map<string, number[]>();
const failCount = (key: string, now = Date.now()) => {
  const arr = (fails.get(key) ?? []).filter((t) => now - t < LOCKOUT);
  fails.set(key, arr);
  return arr.length;
};
const noteFail = (key: string, now = Date.now()) => {
  fails.set(key, [...(fails.get(key) ?? []).filter((t) => now - t < LOCKOUT), now]);
  if (fails.size > 20_000)
    for (const [k, v] of fails) if (!v.length || now - v[v.length - 1] > LOCKOUT) fails.delete(k);
};
export const resetCheckinGuards = () => fails.clear();

function tooMany() {
  return json(
    { error: "Too many tries. Please wait a few minutes and try again." },
    { status: 429, headers: { "retry-after": "120" } },
  );
}
function fail(e: unknown): Response {
  if (e instanceof AtsError) return json({ error: e.message, code: e.code }, { status: e.status });
  log.error("interviews public", { error: String(e) });
  return json({ error: "Something went wrong. Please try again." }, { status: 500 });
}
const safeBody = async (request: Request): Promise<unknown> => {
  const text = await request.text();
  if (text.length > 4000) throw new AtsError(413, "too_large", "That request is too large.");
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new AtsError(400, "invalid", "That request could not be read.");
  }
};

export async function scheduleInfo(request: Request, token: string): Promise<Response> {
  const ip = clientIp(request) ?? "unknown";
  if (!hit(`iv:r:${ip}`, limits().readPerIp, WINDOW)) return tooMany();
  try {
    return json(await publicInfo(getDb(), token));
  } catch (e) {
    return fail(e);
  }
}
export async function scheduleSlots(request: Request, token: string): Promise<Response> {
  const ip = clientIp(request) ?? "unknown";
  if (!hit(`iv:r:${ip}`, limits().readPerIp, WINDOW)) return tooMany();
  try {
    return json(await publicSlots(getDb(), token));
  } catch (e) {
    return fail(e);
  }
}
export async function scheduleBook(request: Request, token: string): Promise<Response> {
  const ip = clientIp(request) ?? "unknown";
  const L = limits();
  if (
    !hit(`iv:w:${ip}`, L.writePerIp, WINDOW) ||
    !hit(`iv:t:${token.slice(0, 12)}`, L.writePerToken, WINDOW)
  )
    return tooMany();
  try {
    return json(await publicBook(getDb(), token, await safeBody(request)));
  } catch (e) {
    return fail(e);
  }
}
export async function scheduleCancel(request: Request, token: string): Promise<Response> {
  const ip = clientIp(request) ?? "unknown";
  const L = limits();
  if (
    !hit(`iv:w:${ip}`, L.writePerIp, WINDOW) ||
    !hit(`iv:t:${token.slice(0, 12)}`, L.writePerToken, WINDOW)
  )
    return tooMany();
  try {
    const b = (await safeBody(request)) as { reason?: unknown };
    return json(
      await publicCancel(getDb(), token, typeof b.reason === "string" ? b.reason : undefined),
    );
  } catch (e) {
    return fail(e);
  }
}

export async function checkinInfo(request: Request, token: string): Promise<Response> {
  if (
    !hit(`ck:${clientIp(request) ?? "unknown"}`, limits().checkinPerIp, WINDOW) ||
    !hit(`ck:t:${token.slice(0, 12)}`, limits().checkinPerToken, WINDOW)
  )
    return tooMany();
  try {
    return json(await publicDrive(getDb(), token));
  } catch (e) {
    return fail(e);
  }
}
export async function checkinSubmit(request: Request, token: string): Promise<Response> {
  const L = limits();
  const t12 = token.slice(0, 12);
  if (
    !hit(`ck:${clientIp(request) ?? "unknown"}`, L.checkinPerIp, WINDOW) ||
    !hit(`ck:t:${t12}`, L.checkinPerToken, WINDOW) ||
    failCount(`ckf:d:${t12}`) >= L.checkinFailsPerDrive
  )
    return tooMany();
  try {
    const b = (await safeBody(request)) as { token_number?: unknown; phone_last4?: unknown };
    const n = Number(b.token_number);
    const p = String(b.phone_last4 ?? "");
    if (!Number.isInteger(n) || n < 1 || !/^\d{4}$/.test(p))
      throw new AtsError(
        422,
        "invalid",
        "Enter your token number and the last 4 digits of your phone.",
      );
    // lockout per queue number: the 4 digits cannot be guessed by trying them all, from any number of addresses
    if (failCount(`ckf:n:${t12}:${n}`) >= L.checkinFailsPerNumber) return tooMany();
    try {
      return json(await publicCheckin(getDb(), token, { token_number: n, phone_last4: p }));
    } catch (e) {
      if (e instanceof AtsError && e.status === 400) {
        noteFail(`ckf:n:${t12}:${n}`);
        noteFail(`ckf:d:${t12}`);
      }
      throw e;
    }
  } catch (e) {
    return fail(e);
  }
}

export async function scheduleRoomConsent(request: Request, token: string): Promise<Response> {
  const ip = clientIp(request) ?? "unknown";
  const L = limits();
  if (
    !hit(`iv:w:${ip}`, L.writePerIp, WINDOW) ||
    !hit(`iv:t:${token.slice(0, 12)}`, L.writePerToken, WINDOW)
  )
    return tooMany();
  try {
    const b = (await safeBody(request)) as { agree?: unknown };
    return json(await publicRoomConsent(getDb(), token, b.agree));
  } catch (e) {
    return fail(e);
  }
}

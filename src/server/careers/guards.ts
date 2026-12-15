/** Abuse guards for the public careers endpoints: sliding window limits, a global cap, and the optional captcha adapter. */
const buckets = new Map<string, number[]>();

/** Allow at most `max` hits in the last `windowMs` for `key`. Per process; fine for one web container. */
export function hit(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  const arr = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (arr.length >= max) {
    buckets.set(key, arr);
    return false;
  }
  arr.push(now);
  buckets.set(key, arr);
  if (buckets.size > 20_000)
    for (const [k, v] of buckets)
      if (!v.length || now - v[v.length - 1] > windowMs) buckets.delete(k);
  return true;
}
export const resetGuards = () => buckets.clear();

const num = (n: string, d: number) => (Number(process.env[n]) > 0 ? Number(process.env[n]) : d);
export const careersLimits = () => ({
  applyPerIp: num("CAREERS_APPLY_PER_IP", 8), // per 10 minutes
  applyPerEmail: num("CAREERS_APPLY_PER_EMAIL", 3), // per 10 minutes
  parsePerIp: num("CAREERS_PARSE_PER_IP", 12), // per 10 minutes
  parseGlobal: num("CAREERS_PARSE_GLOBAL", 300), // per hour, protects the AI budget
  maxFileBytes: num("CAREERS_MAX_FILE_MB", 10) * 1024 * 1024,
  windowMs: 10 * 60_000,
});

/** Captcha adapter: interface only. Off by default (CAREERS_CAPTCHA unset). A provider registers a verifier with `setCaptchaVerifier`. */
export interface CaptchaVerifier {
  id: string;
  verify(token: string, ip: string | null): Promise<boolean>;
}
let verifier: CaptchaVerifier | null = null;
export const setCaptchaVerifier = (v: CaptchaVerifier | null) => (verifier = v);
export const captchaRequired = () => !!verifier && (process.env.CAREERS_CAPTCHA ?? "off") === "on";
export async function captchaOk(token: string | undefined, ip: string | null): Promise<boolean> {
  if (!captchaRequired()) return true;
  if (!token) return false;
  try {
    return await verifier!.verify(token, ip);
  } catch {
    return false;
  }
}
export const getCaptchaVerifier = () => verifier;

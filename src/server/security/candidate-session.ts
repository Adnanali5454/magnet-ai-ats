/**
 * Candidate session cookie. Completely separate from the staff cookie: another cookie name, another derived signing key and
 * audience "candidate". A staff token is not valid as a candidate token and the other way round. No password anywhere.
 */
import { isProduction } from "../env";
import { signPayload, verifyPayload } from "./signing";

export const CANDIDATE_COOKIE = "magnet_candidate";
export const CANDIDATE_SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
const LABEL = "candidate-session-v1";

export interface CandidateSession {
  aud: "candidate";
  /** lower case email */
  sub: string;
  exp: number;
}

export function createCandidateToken(
  email: string,
  now = Date.now(),
  ttl = CANDIDATE_SESSION_TTL_SECONDS,
): string {
  return signPayload(LABEL, {
    aud: "candidate",
    sub: email.trim().toLowerCase(),
    exp: Math.floor(now / 1000) + ttl,
  } satisfies CandidateSession);
}

export function verifyCandidateToken(
  token: string | undefined | null,
  now = Date.now(),
): CandidateSession | null {
  const p = verifyPayload<CandidateSession>(LABEL, token, now);
  if (!p || p.aud !== "candidate" || typeof p.sub !== "string") return null;
  return p;
}

const secure = () => (isProduction() ? "; Secure" : "");

export function candidateCookieHeader(token: string): string {
  return `${CANDIDATE_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${CANDIDATE_SESSION_TTL_SECONDS}${secure()}`;
}

export function clearCandidateCookieHeader(): string {
  return `${CANDIDATE_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure()}`;
}

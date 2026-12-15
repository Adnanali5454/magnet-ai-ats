/** Candidate sign-in endpoints (magic link and 6 digit code). Public, rate limited in issueLogin, no password. */
import { z } from "zod";
import { getDb } from "../db/client";
import { issueLogin, verifyCode, verifyMagicLink } from "../auth/candidate";
import {
  CANDIDATE_COOKIE,
  candidateCookieHeader,
  clearCandidateCookieHeader,
  createCandidateToken,
  verifyCandidateToken,
} from "../security/candidate-session";
import { readCookie } from "../security/session";
import { clientIp, json, sameOrigin } from "./http";

const emailBody = z.object({ email: z.string().max(254), next: z.string().max(300).optional() });

/** Always answers the same way for a valid looking email, whether or not the person is known (no oracle). */
export async function candidateLoginRequest(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return json({ error: "Request origin not allowed" }, { status: 403 });
  const parsed = emailBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Enter a valid email address" }, { status: 400 });
  const r = await issueLogin(getDb(), parsed.data.email, {
    ip: clientIp(request),
    next: parsed.data.next,
  });
  if (!r.ok) {
    if (r.reason === "invalid_email")
      return json({ error: "Enter a valid email address" }, { status: 400 });
    if (r.reason === "not_available")
      return json(
        {
          error:
            "We cannot send sign-in messages right now. Please try again later or contact the hiring team.",
        },
        { status: 503 },
      );
    return json(
      { error: "Too many tries. Please wait a little and try again." },
      { status: 429, headers: { "retry-after": String(r.retryAfterSeconds ?? 60) } },
    );
  }
  return json({
    ok: true,
    message: "If that address can sign in, we have sent a link and a code.",
  });
}

const verifyBody = z.object({ email: z.string().max(254), code: z.string().max(10) });

export async function candidateLoginVerify(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return json({ error: "Request origin not allowed" }, { status: 403 });
  const parsed = verifyBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Enter the 6 digit code" }, { status: 400 });
  const r = await verifyCode(getDb(), parsed.data.email, parsed.data.code.trim());
  if (!r.ok)
    return json(
      {
        error:
          r.reason === "locked"
            ? "Too many wrong codes. Ask for a new one."
            : "That code did not work. Check it or ask for a new one.",
      },
      { status: r.reason === "locked" ? 429 : 400 },
    );
  return json(
    { ok: true },
    { headers: { "set-cookie": candidateCookieHeader(createCandidateToken(r.email)) } },
  );
}

export async function candidateLoginLink(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const r = await verifyMagicLink(getDb(), url.searchParams.get("token") ?? "");
  const next = url.searchParams.get("next");
  const safe = next && next.startsWith("/") && !next.startsWith("//") ? next : "/me";
  if (!r.ok)
    return new Response(null, {
      status: 302,
      headers: { location: "/me?error=link", "cache-control": "no-store" },
    });
  return new Response(null, {
    status: 302,
    headers: {
      location: safe,
      "cache-control": "no-store",
      "set-cookie": candidateCookieHeader(createCandidateToken(r.email)),
    },
  });
}

export async function candidateMe(request: Request): Promise<Response> {
  const s = verifyCandidateToken(readCookie(request.headers.get("cookie"), CANDIDATE_COOKIE));
  if (!s) return json({ error: "Not signed in" }, { status: 401 });
  return json({ email: s.sub });
}

export async function candidateLogout(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return json({ error: "Request origin not allowed" }, { status: 403 });
  return json({ ok: true }, { headers: { "set-cookie": clearCandidateCookieHeader() } });
}

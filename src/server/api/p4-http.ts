/**
 * Public doors added in Phase 4:
 *   POST /api/hris/webhook         events from HRIS (Standard Webhooks signature, idempotent)
 *   GET|POST /api/verify/:token     the employer reply form (token scoped, once)
 *   GET|POST /api/decide/:token     the Teams approve / reject confirm page (GET shows no pay; POST needs a signed-in approver)
 *   POST /api/hooks/bgv/:vendor     background check vendors that call back (the adapter verifies the request)
 * All rate limited; wrong, used and expired links look alike.
 */
import { eq } from "drizzle-orm";
import { getDb } from "../db/client";
import { workspaces } from "../db/schema";
import { AtsError } from "../ats/ctx";
import { hit } from "../careers/guards";
import { receiveHrisWebhook } from "../offers/webhook";
import { decideWithLink, describeForUser } from "../offers/decide-link";
import { receiveVendorWebhook } from "../verification/background";
import { PublicError, describeForm, submitForm } from "../verification/employer";
import { INTERNAL_WORKSPACE_SLUG } from "../services/bootstrap";
import { clientIp, currentUser, json, sameOrigin } from "./http";

const HEADERS = {
  "cache-control": "no-store",
  "x-robots-tag": "noindex, nofollow",
  "referrer-policy": "no-referrer",
};
const out = (body: unknown, status = 200) => json(body, { status, headers: HEADERS });

export const handleHrisWebhook = (request: Request) =>
  receiveHrisWebhook(getDb(), request, clientIp(request));

async function readJson(request: Request, max = 20_000): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > max) throw new PublicError(413, "That is too large");
  if (!text) return {};
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    throw new PublicError(400, "That request could not be read");
  }
}

export async function handleVerifyApi(request: Request, token: string): Promise<Response> {
  const ip = clientIp(request);
  try {
    if (request.method === "GET") return out(await describeForm(getDb(), token, ip));
    if (request.method === "POST") {
      if (!sameOrigin(request)) return out({ error: "Request origin not allowed" }, 403);
      return out(await submitForm(getDb(), token, await readJson(request), ip));
    }
    return out({ error: "Not found" }, 404);
  } catch (e) {
    if (e instanceof PublicError) return out({ error: e.message }, e.status);
    throw e;
  }
}

export async function handleDecideApi(request: Request, token: string): Promise<Response> {
  const ip = clientIp(request);
  if (
    !hit(`decide:ip:${ip ?? "?"}`, 60, 60_000) ||
    !hit(`decide:tok:${token.slice(0, 12)}`, 30, 60_000)
  )
    return out({ error: "Too many requests. Please wait a moment." }, 429);
  const db = getDb();
  const user = await currentUser(request);
  if (request.method === "GET") return out(await describeForUser(db, token, user));
  if (request.method !== "POST") return out({ error: "Not found" }, 404);
  if (!sameOrigin(request)) return out({ error: "Request origin not allowed" }, 403);
  if (!user) return out({ error: "Please sign in to Magnet first, then use the link again." }, 401);
  try {
    const b = await readJson(request, 3000);
    return out(
      await decideWithLink(
        db,
        user,
        token,
        typeof b.comment === "string" ? b.comment : undefined,
        ip,
      ),
    );
  } catch (e) {
    if (e instanceof AtsError) return out({ error: e.message, code: e.code }, e.status);
    if (e instanceof PublicError) return out({ error: e.message }, e.status);
    throw e;
  }
}

export async function handleBgvWebhook(request: Request, vendor: string): Promise<Response> {
  if (request.method !== "POST") return out({ error: "POST only" }, 405);
  if (!hit(`bgv:ip:${clientIp(request) ?? "?"}`, 300, 60_000))
    return out({ error: "Too many requests" }, 429);
  const db = getDb();
  const [ws] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.slug, INTERNAL_WORKSPACE_SLUG));
  if (!ws) return out({ error: "Not ready" }, 503);
  const raw = await request.text();
  if (raw.length > 256 * 1024) return out({ error: "Too large" }, 413);
  const r = await receiveVendorWebhook(db, ws.id, vendor, raw, request.headers);
  return out(
    r.status === 200 ? { ok: true } : { error: r.status === 401 ? "Not accepted" : "Not found" },
    r.status,
  );
}

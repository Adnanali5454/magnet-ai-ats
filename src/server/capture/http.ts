/**
 * Public doors for the capture channels: /api/hooks/capture/<channel>. Every one is rate limited per address, size capped and answers
 * with a constant shape. What each channel checks:
 *   meta      GET hub.verify_token (constant time) for the one-time handshake; POST X-Hub-Signature-256 over the raw body
 *   whatsapp  POST with the secret token from the callback URL (Gupshup does not sign callbacks)
 *   mailbox   Microsoft Graph validationToken handshake and clientState; Gmail Pub/Sub push with a secret token. A notification only
 *             triggers a poll: mail itself is always read by the poll, so a forged notification can cost one poll and nothing else.
 */
import { timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "../db/client";
import { workspaces } from "../db/schema";
import { hit } from "../careers/guards";
import { clientIp, json } from "../api/http";
import { buildContext } from "../connectors/instance";
import { log } from "../log";
import { INTERNAL_WORKSPACE_SLUG } from "../services/bootstrap";
import { getJobQueue } from "../queue/service";
import { answerChallenge, receiveMetaWebhook } from "./meta";
import { receiveWhatsappWebhook } from "./whatsapp";
import { getSecretState } from "./settings";

const HEADERS = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" };
const out = (body: unknown, status = 200) => json(body, { status, headers: HEADERS });
const text = (body: string, status = 200) =>
  new Response(body, {
    status,
    headers: {
      ...HEADERS,
      "x-content-type-options": "nosniff",
      "content-type": "text/plain; charset=utf-8",
    },
  });
const MAX_BODY = 1024 * 1024;

const safeEq = (a: string, b: string) => {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export async function handleCaptureHook(request: Request, channel: string): Promise<Response> {
  if (!hit(`capture:ip:${clientIp(request) ?? "?"}`, 600, 60_000))
    return out({ error: "Too many requests" }, 429);
  const db = getDb();
  const [ws] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.slug, INTERNAL_WORKSPACE_SLUG));
  if (!ws) return out({ error: "Not ready" }, 503);
  const url = new URL(request.url);
  try {
    if (channel === "meta") {
      if (request.method === "GET") {
        const ctx = await buildContext(db, ws.id, "meta");
        const challenge = answerChallenge(url.searchParams, ctx.credentials.verify_token);
        return challenge === null ? out({ error: "Not accepted" }, 403) : text(challenge);
      }
      if (request.method !== "POST") return out({ error: "Not found" }, 404);
      const raw = await readBody(request);
      if (raw === null) return out({ error: "Too large" }, 413);
      const r = await receiveMetaWebhook(db, ws.id, raw, request.headers);
      return out(r.body, r.status);
    }
    if (channel === "whatsapp") {
      if (request.method !== "POST") return out({ error: "Not found" }, 404);
      const raw = await readBody(request);
      if (raw === null) return out({ error: "Too large" }, 413);
      const r = await receiveWhatsappWebhook(
        db,
        ws.id,
        raw,
        url.searchParams.get("token") ?? request.headers.get("x-magnet-token"),
      );
      return out(r.body, r.status);
    }
    if (channel === "mailbox") return await mailboxNotification(request, url, ws.id);
    return out({ error: "Not found" }, 404);
  } catch (e) {
    log.error("capture hook failed", {
      channel,
      error: e instanceof Error ? e.message : String(e),
    });
    return out({ error: "Try again" }, 500); // a 5xx makes the provider retry; the ledger makes the retry safe
  }
}

async function readBody(request: Request): Promise<string | null> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return null;
  const raw = await request.text();
  return raw.length > MAX_BODY ? null : raw;
}

async function mailboxNotification(request: Request, url: URL, workspaceId: string) {
  // Microsoft Graph subscription handshake: echo the token as plain text within 10 seconds
  const vt = url.searchParams.get("validationToken");
  if (vt) return vt.length <= 512 ? text(vt) : out({ error: "Not accepted" }, 400);
  if (request.method !== "POST") return out({ error: "Not found" }, 404);
  const raw = await readBody(request);
  if (raw === null) return out({ error: "Too large" }, 413);
  const want = (await getSecretState(getDb(), workspaceId, "mailbox", "pushSecret")) ?? "";
  let ok = false;
  try {
    const body = JSON.parse(raw) as { value?: { clientState?: string }[] };
    if (want) {
      ok = (body.value ?? []).some(
        (v) => typeof v.clientState === "string" && safeEq(v.clientState, want),
      );
      const token = url.searchParams.get("token");
      if (!ok && token && safeEq(token, want)) ok = true; // Gmail Pub/Sub push: the secret rides in the push endpoint URL
    }
  } catch {
    /* not JSON */
  }
  if (!ok) return out({ error: "Not accepted" }, 401);
  await getJobQueue()
    .enqueue("capture.mailbox_poll", {}, { singletonKey: "push" })
    .catch(() => undefined);
  return out({ ok: true }, 202);
}

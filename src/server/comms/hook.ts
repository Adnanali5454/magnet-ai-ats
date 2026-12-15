/**
 * POST /hooks/comms/<workspace>/<provider>/<token>: delivery status, replies and template reviews from a messaging provider, and inbound email as
 * a small JSON document (provider "email"). The address token is the capability; when the connector has a webhook secret the body must also be signed.
 * Size capped and rate limited. Provider retries are safe: every event is stored once.
 */
import { createHmac } from "node:crypto";
import type { Db } from "../db/client";
import { integrationLogs } from "../db/schema";
import { buildContext } from "../connectors/instance";
import { getDefinition } from "../connectors/registry";
import "../connectors/definitions";
import { log, requestIdFrom, withRequestId } from "../log";
import { rateLimit } from "../rest/limits";
import { getDb } from "../db/client";
import { isUuid } from "../ats/ctx";
import { applyProviderTemplateStatus } from "./templates";
import { parseInboundEmail, type InboundEmailDoc } from "./providers/email";
import { emptyParsed, type ParsedWebhook } from "./providers/types";
import { recordProviderEvents } from "./webhooks";
import { receiveInbound } from "./inbound";
import { prescreenOnInbound } from "../prescreen/whatsapp";
import { URL_TOKEN_HEADER, URL_TOKEN_PARAM, signatureOk, tokenMatches } from "./webhook-auth";

export const MAX_HOOK_BODY = 256 * 1024;

export async function processParsed(
  db: Db,
  workspaceId: string,
  provider: string,
  parsed: ParsedWebhook,
) {
  const ev = await recordProviderEvents(db, workspaceId, provider, parsed.events);
  let replies = 0;
  let optOuts = 0;
  for (const m of parsed.inbound) {
    const r = await receiveInbound(db, workspaceId, provider, m);
    if (!r.duplicate) replies++;
    if (r.intent === "stop") optOuts++;
    // a WhatsApp pre-screen in progress reads the reply (STOP was already recorded above, so it only ends the conversation)
    if (!r.duplicate && m.channel === "whatsapp")
      await prescreenOnInbound(db, workspaceId, m, r).catch((e) =>
        log.warn("prescreen inbound failed", { error: e instanceof Error ? e.message : String(e) }),
      );
  }
  let templates = 0;
  for (const t of parsed.templates)
    templates += await applyProviderTemplateStatus(db, workspaceId, provider, t);
  return { ...ev, replies, opt_outs: optOuts, templates };
}

const json = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...extra },
  });

export async function handleCommsHook(
  request: Request,
  workspaceId: string,
  provider: string,
  token: string,
): Promise<Response> {
  const requestId = requestIdFrom(request);
  return withRequestId(requestId, async () => {
    const h = { "x-request-id": requestId };
    if (
      !isUuid(workspaceId) ||
      !/^[a-z0-9_]{2,40}$/.test(provider) ||
      !tokenMatches(workspaceId, provider, token)
    )
      return json(404, { error: "Not found" }, h);
    const rl = rateLimit(`commshook:${workspaceId}:${provider}`, 1200);
    if (!rl.ok)
      return json(
        429,
        { error: "Too many requests" },
        { ...h, "retry-after": String(rl.resetSec) },
      );
    if (Number(request.headers.get("content-length") ?? 0) > MAX_HOOK_BODY)
      return json(413, { error: "Payload too large" }, h);
    const raw = await request.text();
    if (raw.length > MAX_HOOK_BODY) return json(413, { error: "Payload too large" }, h);
    let payload: unknown;
    try {
      payload = raw ? JSON.parse(raw) : {};
    } catch {
      return json(400, { error: "Send JSON" }, h);
    }
    const db = getDb();
    let parsed: ParsedWebhook = emptyParsed();
    if (provider === "email") {
      const secret = process.env.COMMS_INBOUND_EMAIL_SECRET;
      // signed with a timestamp (x-magnet-timestamp, within five minutes); with no secret set the hook refuses everything in production
      if (!signatureOk(raw, request.headers, secret, { timestamped: true }))
        return json(401, { error: "Bad signature" }, h);
      parsed = parseInboundEmail(payload as InboundEmailDoc);
    } else {
      const def = getDefinition(provider);
      if (!def?.inboundWebhook) return json(404, { error: "Not found" }, h);
      const ctx = await buildContext(db, workspaceId, provider);
      // a provider that cannot sign may send a secret in the address (?wt=...): hand it to the connector as one trusted header
      const headers = new Headers(request.headers);
      headers.delete(URL_TOKEN_HEADER);
      const wt = new URL(request.url).searchParams.get(URL_TOKEN_PARAM);
      if (wt) headers.set(URL_TOKEN_HEADER, wt);
      if (!(await def.inboundWebhook.verify(raw, headers, ctx)))
        return json(401, { error: "Bad signature" }, h);
      parsed = (await def.inboundWebhook.handle({
        ctx,
        rawBody: raw,
        headers: request.headers,
        payload,
      })) as ParsedWebhook;
    }
    const out = await processParsed(db, workspaceId, provider, parsed);
    try {
      await db.insert(integrationLogs).values({
        workspaceId,
        connectorType: provider === "email" ? "microsoft_365" : provider,
        direction: "inbound",
        action: "comms_webhook",
        method: "POST",
        url: `/hooks/comms/${provider}`,
        responseStatus: 200,
        responseBody: JSON.stringify(out),
        ok: true,
      });
    } catch {
      /* a log write must not fail the webhook */
    }
    log.info("comms webhook", { provider, ...out });
    return json(200, { ok: true, ...out }, h);
  });
}

/** Test helper: the signature header value a provider with a webhook secret would send (with a timestamp it covers "<timestamp>.<body>"). */
export const signForTest = (raw: string, secret: string, timestamp?: string | number) =>
  createHmac("sha256", secret)
    .update(timestamp === undefined ? raw : `${timestamp}.${raw}`)
    .digest("hex");

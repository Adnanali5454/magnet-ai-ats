/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Spur and Sigmo adapter. Neither provider's API is verified yet (Spur: address set by the owner; Sigmo: waiting for docs and a key), so both speak
 * one plain JSON envelope that is documented in docs/COMMS.md. The connector shows "not verified" and stays switched off until a sandbox
 * test passes; when the real shapes are known only this file changes.
 *   send:     POST <baseUrl><sendPath>  { to, channel, text, template?, params?, reference }  ->  { id } or { error }
 *   webhook:  { events: [{ id, message_id, status, code?, reason?, at? }], messages: [{ id, from, channel, text, at? }] }
 */
import {
  ProviderError,
  emptyParsed,
  permanentStatus,
  toDate,
  type DeliveryStatus,
  type ParsedWebhook,
  type SendParams,
} from "./types";

export function buildGenericSend(
  baseUrl: string | undefined,
  sendPath: string | undefined,
  apiKey: string,
  channel: string,
  to: string,
  body: string,
  p: SendParams,
) {
  if (!baseUrl) throw new ProviderError("Set the API address first", true, "not_set_up");
  const url = `${baseUrl.replace(/\/+$/, "")}${sendPath?.startsWith("/") ? sendPath : "/messages"}`;
  return {
    url,
    init: {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        to,
        channel,
        text: body,
        reference: p.clientRef,
        ...(p.providerTemplateId ? { template: p.providerTemplateId, params: p.vars ?? [] } : {}),
      }),
    } as RequestInit,
  };
}

export function readGenericSend(status: number, text: string): { providerMessageId: string } {
  let j: any = null;
  try {
    j = JSON.parse(text);
  } catch {
    /* not json */
  }
  if (status >= 400)
    throw new ProviderError(
      String(j?.error ?? `The provider answered HTTP ${status}`).slice(0, 200),
      permanentStatus(status),
      String(j?.code ?? status),
    );
  if (!j?.id)
    throw new ProviderError(
      String(j?.error ?? "No message id in the answer").slice(0, 200),
      true,
      "rejected",
    );
  return { providerMessageId: String(j.id) };
}

const OK: DeliveryStatus[] = ["queued", "sent", "delivered", "read", "failed"];
export function parseGenericWebhook(payload: any): ParsedWebhook {
  const out = emptyParsed();
  for (const e of Array.isArray(payload?.events) ? payload.events : []) {
    const status = String(e.status ?? "").toLowerCase() as DeliveryStatus;
    if (!OK.includes(status) || !e.message_id) continue;
    out.events.push({
      eventId: String(e.id ?? `${e.message_id}:${status}:${e.at ?? ""}`),
      providerMessageId: String(e.message_id),
      status,
      code: e.code != null ? String(e.code) : null,
      reason: e.reason ?? null,
      at: toDate(e.at),
    });
  }
  for (const m of Array.isArray(payload?.messages) ? payload.messages : []) {
    const channel = m.channel === "sms" || m.channel === "email" ? m.channel : "whatsapp";
    if (m.from)
      out.inbound.push({
        eventId: `in:${m.id ?? m.from + ":" + m.at}`,
        channel,
        from: String(m.from),
        text: String(m.text ?? ""),
        at: toDate(m.at),
      });
  }
  return out;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Gupshup WhatsApp adapter (default WhatsApp provider). Shapes follow Gupshup's public WhatsApp API documentation as we know it
 * (template and session message endpoints with the `apikey` header; message-event and message callbacks). Not yet run against a real
 * account: the connector says so, and tests use recorded fixtures in tests/fixtures/comms/gupshup.
 */
import {
  ProviderError,
  emptyParsed,
  permanentStatus,
  toDate,
  type ParsedWebhook,
  type SendParams,
} from "./types";

export const GUPSHUP_BASE = "https://api.gupshup.io";

export interface GupshupConfig {
  appName?: string;
  senderNumber?: string;
}

export function buildGupshupSend(
  cfg: GupshupConfig,
  apiKey: string,
  to: string,
  body: string,
  p: SendParams,
) {
  if (!cfg.senderNumber || !cfg.appName)
    throw new ProviderError("Gupshup needs the app name and the sender number", true, "not_set_up");
  const form = new URLSearchParams();
  form.set("channel", "whatsapp");
  form.set("source", cfg.senderNumber.replace(/\D+/g, ""));
  form.set("destination", to.replace(/\D+/g, ""));
  form.set("src.name", cfg.appName);
  let path = "/wa/api/v1/msg";
  if (p.providerTemplateId) {
    path = "/wa/api/v1/template/msg";
    form.set("template", JSON.stringify({ id: p.providerTemplateId, params: p.vars ?? [] }));
  } else {
    form.set("message", JSON.stringify({ type: "text", text: body }));
  }
  return {
    url: `${GUPSHUP_BASE}${path}`,
    init: {
      method: "POST",
      headers: { apikey: apiKey, "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    } as RequestInit,
  };
}

export function readGupshupSend(status: number, text: string): { providerMessageId: string } {
  let j: any = null;
  try {
    j = JSON.parse(text);
  } catch {
    /* not json */
  }
  if (status >= 400)
    throw new ProviderError(
      `Gupshup answered HTTP ${status}`,
      permanentStatus(status),
      String(j?.code ?? status),
    );
  if (j?.status === "error" || !j?.messageId)
    throw new ProviderError(
      String(j?.message ?? "Gupshup did not accept the message").slice(0, 200),
      true,
      String(j?.code ?? "rejected"),
    );
  return { providerMessageId: String(j.messageId) };
}

const STATUS: Record<string, "queued" | "sent" | "delivered" | "read" | "failed"> = {
  enqueued: "queued",
  submitted: "queued",
  sent: "sent",
  delivered: "delivered",
  read: "read",
  failed: "failed",
};

export function parseGupshupWebhook(payload: any): ParsedWebhook {
  const out = emptyParsed();
  const type = payload?.type;
  const p = payload?.payload ?? {};
  if (type === "message-event") {
    const status = STATUS[String(p.type ?? "").toLowerCase()];
    if (!status) return out;
    const providerMessageId = String(p.gsId ?? p.id ?? "");
    const inner = p.payload ?? {};
    out.events.push({
      eventId: `${providerMessageId}:${p.type}:${inner.ts ?? payload.timestamp ?? ""}`,
      providerMessageId: providerMessageId || null,
      status,
      code: inner.code != null ? String(inner.code) : null,
      reason: inner.reason ? String(inner.reason).slice(0, 200) : null,
      at: toDate(inner.ts ?? payload.timestamp),
    });
  } else if (type === "message") {
    const kind = String(p.type ?? p.payload?.type ?? "text").toLowerCase();
    // a voice note: v2 messages of type "audio" or "voice" carry the file address (shape follows Gupshup's docs, not yet seen live)
    const voice = ["audio", "voice"].includes(kind) && p.payload?.url;
    const text = String(p.payload?.text ?? p.payload?.caption ?? (voice ? "[voice note]" : ""));
    const from = String(p.source ?? p.sender?.phone ?? "");
    if (from)
      out.inbound.push({
        eventId: `in:${p.id ?? from + ":" + payload.timestamp}`,
        channel: "whatsapp",
        from,
        text,
        at: toDate(payload.timestamp),
        ...(voice
          ? {
              media: {
                url: String(p.payload.url),
                contentType: String(p.payload.contentType ?? "audio/ogg"),
                durationSec: Number(p.payload.duration) || null,
              },
            }
          : {}),
      });
  } else if (type === "template-event") {
    const id = String(p.id ?? p.elementName ?? "");
    const s = String(p.status ?? "").toLowerCase();
    const map: Record<string, "approved" | "rejected" | "pending" | "paused"> = {
      approved: "approved",
      rejected: "rejected",
      pending: "pending",
      paused: "paused",
    };
    if (id && map[s])
      out.templates.push({ providerTemplateId: id, status: map[s], reason: p.reason ?? null });
  }
  return out;
}

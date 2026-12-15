/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * MSG91 adapter: SMS through the Flow API (DLT registered templates; the DLT template id is the provider template id) and WhatsApp through
 * the outbound bulk endpoint. Shapes follow MSG91's public documentation as we know it. Not yet run against a real account.
 */
import {
  ProviderError,
  emptyParsed,
  permanentStatus,
  toDate,
  type ParsedWebhook,
  type SendParams,
} from "./types";

export interface Msg91Config {
  senderId?: string;
  whatsappNumber?: string;
  whatsappNamespace?: string;
}

export function buildMsg91Send(
  cfg: Msg91Config,
  authkey: string,
  channel: "sms" | "whatsapp",
  to: string,
  body: string,
  p: SendParams,
) {
  const mobile = to.replace(/\D+/g, "");
  if (channel === "sms") {
    if (!p.providerTemplateId)
      throw new ProviderError(
        "SMS in India needs a DLT registered template",
        true,
        "no_dlt_template",
      );
    const recipient: Record<string, string> = { mobiles: mobile };
    (p.vars ?? []).forEach((v, i) => (recipient[`VAR${i + 1}`] = v));
    return {
      url: "https://control.msg91.com/api/v5/flow/",
      init: {
        method: "POST",
        headers: { authkey, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          template_id: p.providerTemplateId,
          short_url: "0",
          ...(cfg.senderId ? { sender: cfg.senderId } : {}),
          recipients: [recipient],
        }),
      } as RequestInit,
    };
  }
  if (!cfg.whatsappNumber)
    throw new ProviderError("MSG91 WhatsApp needs the integrated number", true, "not_set_up");
  const components: Record<string, { type: string; value: string }> = {};
  (p.vars ?? []).forEach((v, i) => (components[`body_${i + 1}`] = { type: "text", value: v }));
  return {
    url: "https://api.msg91.com/api/v5/whatsapp/whatsapp-outbound-message/bulk/",
    init: {
      method: "POST",
      headers: { authkey, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        integrated_number: cfg.whatsappNumber.replace(/\D+/g, ""),
        content_type: "template",
        payload: {
          messaging_product: "whatsapp",
          type: "template",
          template: {
            name: p.templateName ?? p.providerTemplateId,
            language: { code: p.language ?? "en", policy: "deterministic" },
            ...(cfg.whatsappNamespace ? { namespace: cfg.whatsappNamespace } : {}),
            to_and_components: [{ to: [mobile], components }],
          },
        },
      }),
    } as RequestInit,
  };
}

export function readMsg91Send(status: number, text: string): { providerMessageId: string } {
  let j: any = null;
  try {
    j = JSON.parse(text);
  } catch {
    /* not json */
  }
  if (status >= 400)
    throw new ProviderError(
      `MSG91 answered HTTP ${status}`,
      permanentStatus(status),
      String(status),
    );
  const failed = j?.type === "error" || j?.status === "fail" || j?.hasError === true;
  const id = j?.request_id ?? j?.message ?? j?.data?.request_id;
  if (failed || !id)
    throw new ProviderError(
      String(j?.message ?? j?.errors ?? "MSG91 did not accept the message").slice(0, 200),
      true,
      String(j?.code ?? "rejected"),
    );
  return { providerMessageId: String(id) };
}

const DLR: Record<string, "sent" | "delivered" | "failed" | "read"> = {
  "1": "delivered",
  delivered: "delivered",
  "2": "failed",
  failed: "failed",
  "9": "failed",
  sent: "sent",
  read: "read",
};

/** SMS delivery reports ({requestId, report:[{status, desc, number}]}) and WhatsApp status and message callbacks. */
export function parseMsg91Webhook(payload: any): ParsedWebhook {
  const out = emptyParsed();
  const items: any[] = Array.isArray(payload) ? payload : [payload];
  for (const it of items) {
    if (!it || typeof it !== "object") continue;
    if (Array.isArray(it.report)) {
      for (const r of it.report) {
        const status = DLR[String(r.status ?? r.desc ?? "").toLowerCase()];
        if (!status || !it.requestId) continue;
        out.events.push({
          eventId: `${it.requestId}:${r.number ?? ""}:${r.status}`,
          providerMessageId: String(it.requestId),
          status,
          code: r.status != null ? String(r.status) : null,
          reason: r.desc ?? null,
          at: toDate(r.date),
        });
      }
    } else if (it.direction === "1" || it.direction === "incoming" || it.contentType === "text") {
      const from = String(it.customerNumber ?? it.from ?? "");
      if (from)
        out.inbound.push({
          eventId: `in:${it.uuid ?? it.messageId ?? from + ":" + it.timestamp}`,
          channel: "whatsapp",
          from,
          text: String(it.text ?? it.content ?? ""),
          at: toDate(it.timestamp),
        });
    } else if (it.status && (it.request_id || it.uuid)) {
      const status = DLR[String(it.status).toLowerCase()];
      if (status)
        out.events.push({
          eventId: `${it.uuid ?? it.request_id}:${it.status}:${it.timestamp ?? ""}`,
          providerMessageId: String(it.request_id ?? it.uuid),
          status,
          code: it.error_code != null ? String(it.error_code) : null,
          reason: it.reason ?? null,
          at: toDate(it.timestamp),
        });
    }
  }
  return out;
}

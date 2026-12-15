/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Email through Microsoft Graph (app-only, `Mail.Send`, sent as the shared mailbox) and reading replies. Graph's sendMail answers 202 with no
 * id, so the hub keeps its own message id in an `X-Magnet-Ref` header: the reply parser finds the message again from `In-Reply-To` or that header.
 * Inbound mail reaches Magnet as a small JSON document (`POST /hooks/comms/<workspace>/email/<token>`), sent by a mailbox flow such as Power
 * Automate or Graph change notifications; `parseInboundEmail` cleans it (quoted history, signatures, auto replies, bounces).
 */
import { ProviderError, emptyParsed, permanentStatus, toDate, type ParsedWebhook } from "./types";

export function buildGraphSend(
  mailbox: string,
  token: string,
  to: string,
  subject: string,
  body: string,
  clientRef: string,
) {
  return {
    url: `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(mailbox)}/sendMail`,
    init: {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        message: {
          subject,
          body: { contentType: "Text", content: body },
          toRecipients: [{ emailAddress: { address: to } }],
          internetMessageHeaders: [{ name: "X-Magnet-Ref", value: clientRef }],
        },
        saveToSentItems: true,
      }),
    } as RequestInit,
  };
}
export function readGraphSend(
  status: number,
  text: string,
  clientRef: string,
): { providerMessageId: string } {
  if (status === 202 || status === 200) return { providerMessageId: clientRef };
  let j: any = null;
  try {
    j = JSON.parse(text);
  } catch {
    /* not json */
  }
  throw new ProviderError(
    String(j?.error?.message ?? `Microsoft answered HTTP ${status}`).slice(0, 200),
    permanentStatus(status),
    String(j?.error?.code ?? status),
  );
}

const QUOTE_START = [
  /^on .{5,120} wrote:\s*$/i,
  /^-{2,}\s*original message\s*-{2,}/i,
  /^_{5,}\s*$/,
  /^from:\s.+/i,
  /^(\d{1,2}[./]\d{1,2}[./]\d{2,4}|\w{3,9},? \w{3,9} \d{1,2},? \d{4}).{0,80}(wrote|<.+@.+>):?\s*$/i,
  /^>+\s?/,
];
/** Keeps what the person typed: drops quoted history ("On ... wrote:", "> ..."), the signature after "-- " and trailing blank lines. */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const keep: string[] = [];
  for (const l of lines) {
    if (l.trim() === "--" || l === "-- ") break;
    if (QUOTE_START.some((r) => r.test(l.trim()))) break;
    keep.push(l);
  }
  return keep.join("\n").trim();
}

export interface InboundEmailDoc {
  id?: string;
  from?: string;
  subject?: string;
  text?: string;
  in_reply_to?: string;
  headers?: Record<string, string>;
  received_at?: string;
}

const AUTO_SUBJECT = /^(automatic reply|auto[- ]?reply|out of office|autoreply)/i;
const BOUNCE_FROM = /^(mailer-daemon|postmaster)@/i;
const BOUNCE_SUBJECT =
  /(delivery status notification|undeliverable|mail delivery failed|returned mail)/i;

export function parseInboundEmail(doc: InboundEmailDoc): ParsedWebhook {
  const out = emptyParsed();
  const from = String(doc.from ?? "")
    .replace(/^.*<([^>]+)>.*$/, "$1")
    .trim()
    .toLowerCase();
  if (!from) return out;
  const h = Object.fromEntries(
    Object.entries(doc.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]),
  );
  const subject = String(doc.subject ?? "").slice(0, 300);
  const auto =
    (h["auto-submitted"] && h["auto-submitted"] !== "no") ||
    /bulk|junk|list/i.test(h["precedence"] ?? "") ||
    AUTO_SUBJECT.test(subject);
  const bounce = BOUNCE_FROM.test(from) || BOUNCE_SUBJECT.test(subject);
  out.inbound.push({
    eventId: `in:${doc.id ?? `${from}:${doc.received_at ?? subject}`}`,
    channel: "email",
    from,
    subject,
    text: stripQuoted(String(doc.text ?? "")).slice(0, 8000),
    at: toDate(doc.received_at),
    kind: bounce ? "bounce" : auto ? "auto_reply" : "message",
    inReplyTo: doc.in_reply_to ?? h["x-magnet-ref"] ?? null,
  });
  return out;
}

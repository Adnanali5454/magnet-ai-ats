/** The small contract between the hub and a messaging provider adapter. Adapters are pure: they build requests and read responses and webhooks. */
import type { Channel } from "../common";

/** What the hub hands to a connector's channel function in `OutboundMessage.params`. */
export interface SendParams {
  /** our message id: sent as the provider's own reference so a retry after a crash cannot create a second message */
  clientRef: string;
  language?: string;
  /** the provider's id of an approved template (WhatsApp, DLT SMS), when the message came from one */
  providerTemplateId?: string;
  templateName?: string;
  /** values for the template's variables, in order */
  vars?: string[];
}

export class ProviderError extends Error {
  constructor(
    message: string,
    /** true: this provider will not accept the message (bad number, template not approved, bad key). The hub moves to the next provider. */
    public permanent: boolean,
    public code?: string,
  ) {
    super(message);
  }
}

export type DeliveryStatus = "queued" | "sent" | "delivered" | "read" | "failed";
export interface ParsedEvent {
  eventId: string;
  providerMessageId?: string | null;
  clientRef?: string | null;
  status: DeliveryStatus;
  code?: string | null;
  reason?: string | null;
  at?: Date;
}
export interface ParsedInbound {
  eventId: string;
  channel: Channel;
  from: string;
  text: string;
  subject?: string | null;
  at?: Date;
  /** email only: set for auto replies and bounces so they are not treated as a person's answer */
  kind?: "message" | "auto_reply" | "bounce";
  inReplyTo?: string | null;
  /** WhatsApp voice note or other media the provider points to; the text is then a short label, not the words spoken */
  media?: { url: string; contentType: string; durationSec?: number | null };
}
export interface ParsedTemplateStatus {
  providerTemplateId: string;
  status: "approved" | "rejected" | "pending" | "paused";
  reason?: string | null;
}
export interface ParsedWebhook {
  events: ParsedEvent[];
  inbound: ParsedInbound[];
  templates: ParsedTemplateStatus[];
}
export const emptyParsed = (): ParsedWebhook => ({ events: [], inbound: [], templates: [] });

/** HTTP status to permanent / temporary: 4xx other than 408 and 429 is the provider saying no. */
export const permanentStatus = (s: number) => s >= 400 && s < 500 && s !== 408 && s !== 429;
export const toDate = (v: unknown): Date | undefined => {
  if (v == null) return undefined;
  const n = typeof v === "number" ? v : Number(v);
  if (Number.isFinite(n) && n > 0) return new Date(n < 1e12 ? n * 1000 : n);
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? undefined : d;
};

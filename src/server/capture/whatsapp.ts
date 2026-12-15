/**
 * "Send your CV on WhatsApp" through Gupshup's inbound webhook. A file sent to the careers number becomes an application; a text message
 * gets a drafted consent prompt for a person to approve. The inbound payload shape (v2: type "message", payload.type "file" / "text")
 * follows Gupshup's public docs and is NOT verified against a live account; the media download is an adapter so it can be replaced.
 * Gupshup does not sign callbacks, so the callback URL carries a secret token (credential `inbound_token`) compared in constant time.
 */
import { timingSafeEqual } from "node:crypto";
import { and, eq, gte, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { captureEvents, jobs } from "../db/schema";
import { buildContext } from "../connectors/instance";
import { toE164 } from "../ai/rule-extract";
import { assertSafeUrl } from "../webhooks/ssrf";
import { PermanentError, asString, sha } from "./common";
import { createDraft, sentConsentPrompt } from "./drafts";
import { detectIntent } from "../comms/intent";
import { isSuppressed, suppress, unsuppress } from "./suppression";
import { channelGate } from "./gate";
import { recordEvent, type EventRow } from "./ledger";
import { dispatchEvent, type HandlerResult } from "./process";
import { getConfig } from "./settings";
import { submitCaptured } from "./submit";
import { usableName } from "./mailbox/parse";
import { sniff, RESUME_KINDS } from "../intake/filetype";
import { limits } from "../intake/limits";

export interface InboundWhatsapp {
  id: string;
  from: string;
  name?: string;
  type: "text" | "file" | "other";
  text?: string;
  media?: { url: string; name?: string; contentType?: string; size?: number };
  at?: number;
}

/** Read Gupshup's inbound body. Delivery receipts (message-event) and other kinds return null. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseGupshup(body: any): InboundWhatsapp | null {
  if (!body || body.type !== "message" || !body.payload) return null;
  const p = body.payload;
  const inner = p.payload ?? {};
  const t = String(p.type ?? "");
  const base = {
    id: String(p.id ?? ""),
    from: String(p.source ?? p.sender?.phone ?? ""),
    name: asString(p.sender?.name, 120),
    at: Number(body.timestamp) || undefined,
  };
  if (!base.id || !base.from) return null;
  if (t === "text") return { ...base, type: "text", text: asString(inner.text, 2000) };
  if (["file", "document", "image"].includes(t) && inner.url)
    return {
      ...base,
      type: "file",
      text: asString(inner.caption, 1000),
      media: {
        url: String(inner.url),
        name: asString(inner.name ?? inner.filename, 200),
        contentType: asString(inner.contentType, 100),
        size: Number(inner.size) || undefined,
      },
    };
  return { ...base, type: "other" };
}

const safeEq = (a: string, b: string) => {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export interface WebhookReply {
  status: number;
  body: Record<string, unknown>;
}

export async function receiveWhatsappWebhook(
  db: Db,
  workspaceId: string,
  raw: string,
  token: string | null,
): Promise<WebhookReply> {
  const ctx = await buildContext(db, workspaceId, "gupshup");
  const want = ctx.credentials.inbound_token;
  if (!ctx.connectorId || !want)
    return { status: 503, body: { error: "WhatsApp capture is not set up" } };
  if (!token || !safeEq(token, want)) return { status: 401, body: { error: "Not accepted" } };
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return { status: 400, body: { error: "Body must be JSON" } };
  }
  const m = parseGupshup(body);
  if (!m) return { status: 200, body: { ignored: true } };
  // switched off: keep the message (Gupshup has no backfill) but parked, untouched until the channel is on again
  const gate = await channelGate(db, workspaceId, "whatsapp");
  const rec = await recordEvent(db, {
    workspaceId,
    channel: "whatsapp",
    ...(gate.open ? {} : { status: "parked" as const, reason: gate.reason }),
    kind: m.type === "file" ? "media" : "text",
    externalId: m.id,
    threadKey: sha(m.from.replace(/\D/g, "")).slice(0, 16),
    occurredAt: m.at ? new Date(m.at) : null,
    payload: m,
  });
  if (rec.fresh && gate.open) await dispatchEvent(db, rec.id);
  return { status: 200, body: { received: true, ...(gate.open ? {} : { parked: true }) } };
}

// ---- media download ---------------------------------------------------------------------------------------------------------------

export type MediaFetcher = (
  url: string,
  headers: Record<string, string>,
) => Promise<{ status: number; bytes: Uint8Array }>;
let fetcher: MediaFetcher | null = null;
/** Tests and demos replace the download. */
export const setMediaFetcher = (f: MediaFetcher | null) => (fetcher = f);

const allowedHost = (host: string) => {
  const extra = (process.env.MAGNET_WHATSAPP_MEDIA_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return host === "gupshup.io" || host.endsWith(".gupshup.io") || extra.includes(host);
};

async function download(url: string, apiKey?: string) {
  let u: URL;
  try {
    u = assertSafeUrl(url);
  } catch (e) {
    throw new PermanentError(
      `The file address is not allowed: ${e instanceof Error ? e.message : "unsafe address"}`,
    );
  }
  if (u.protocol !== "https:" || !allowedHost(u.hostname.toLowerCase()))
    throw new PermanentError("The file is not on a Gupshup media host, so it was not downloaded");
  const headers: Record<string, string> = apiKey ? { apikey: apiKey } : {};
  if (fetcher) return fetcher(url, headers);
  const max = limits().maxFileBytes;
  const res = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(20_000) });
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > max) throw new PermanentError("The file is larger than the upload limit");
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { status: res.status, bytes };
}

// ---- processing -----------------------------------------------------------------------------------------------------------------------

const JOB_CODE = /\bJOB-\d{3,6}\b/i;

export async function handleWhatsappEvent(
  db: Db,
  e: EventRow,
  payload: Record<string, unknown>,
): Promise<HandlerResult> {
  const m = payload as unknown as InboundWhatsapp;
  const cfg = await getConfig(db, e.workspaceId, "whatsapp");
  const phone = toE164(m.from.startsWith("+") ? m.from : `+${m.from}`);
  const phoneHash = sha(m.from.replace(/\D/g, "")).slice(0, 16);
  if (!phone) throw new PermanentError("The sender number is not a valid phone number");

  // opt-out first, before any draft or download: STOP, UNSUBSCRIBE and the Hindi / Hinglish ways of saying it
  const intent = m.type === "text" && m.text ? detectIntent(m.text) : null;
  if (intent?.kind === "stop") {
    await suppress(db, e.workspaceId, "whatsapp", phone, {
      eventId: e.id,
      keyword: intent.keyword,
    });
    return {
      status: "skipped",
      result: {
        reason: "The sender asked to stop: put on the opt-out list, nothing drafted",
        opted_out: true,
        phone_hash: phoneHash,
      },
    };
  }
  if (await isSuppressed(db, e.workspaceId, "whatsapp", phone)) {
    if (intent?.kind === "start") {
      await unsuppress(db, e.workspaceId, "whatsapp", phone, {
        eventId: e.id,
        keyword: intent.keyword,
      });
      return {
        status: "skipped",
        result: { reason: "The sender opted back in", opted_in: true, phone_hash: phoneHash },
      };
    }
    return {
      status: "skipped",
      result: {
        reason: "This number opted out: nothing was read, saved or drafted",
        suppressed: true,
        phone_hash: phoneHash,
      },
    };
  }

  if (m.type !== "file" || !m.media) {
    // a greeting or a question: draft the consent prompt once a day per number, never reply on our own
    const recent = await priorPrompt(db, e, phoneHash);
    let draftId: string | null = null;
    if (!recent && m.type === "text")
      draftId = await createDraft(db, {
        workspaceId: e.workspaceId,
        eventId: e.id,
        channel: "whatsapp",
        to: phone,
        template: "whatsapp_cv_prompt",
      });
    return {
      status: "skipped",
      result: {
        reason:
          m.type === "text"
            ? "A text message, no file: a reply is drafted for a person"
            : "Not a file or text message",
        draft_id: draftId,
        phone_hash: phoneHash,
      },
    };
  }

  // consent is recorded only after the consent prompt was answered: a CV that arrives before any prompt was sent is not read
  const consentProof = await sentConsentPrompt(db, e.workspaceId, phone);
  if (!consentProof) {
    const recent = await priorPrompt(db, e, phoneHash);
    const draftId = recent
      ? null
      : await createDraft(db, {
          workspaceId: e.workspaceId,
          eventId: e.id,
          channel: "whatsapp",
          to: phone,
          template: "whatsapp_cv_prompt",
        });
    return {
      status: "skipped",
      result: {
        reason:
          "No consent prompt has been sent to this number yet: the file was not read. A prompt is drafted for a person; ask the candidate to send the CV again after it",
        awaiting_consent: true,
        draft_id: draftId,
        phone_hash: phoneHash,
      },
    };
  }
  const ctx = await buildContext(db, e.workspaceId, "gupshup");
  const got = await download(m.media.url, ctx.credentials.api_key);
  if (got.status === 404 || got.status === 410)
    throw new PermanentError("The file link has expired; ask the candidate to send it again");
  if (got.status >= 400) throw new Error(`The media host answered HTTP ${got.status}`);
  const kind = sniff(got.bytes).kind;
  if (!got.bytes.length || !RESUME_KINDS.includes(kind as never)) {
    const draftId = await createDraft(db, {
      workspaceId: e.workspaceId,
      eventId: e.id,
      channel: "whatsapp",
      to: phone,
      template: "whatsapp_cv_unreadable",
    });
    return {
      status: "skipped",
      result: {
        reason: "The file is empty or not a supported type",
        draft_id: draftId,
        phone_hash: phoneHash,
      },
    };
  }
  const code = m.text ? JOB_CODE.exec(m.text)?.[0]?.toUpperCase() : undefined;
  let jobId = cfg.defaultJobId ?? null;
  if (code) {
    const [j] = await db
      .select({ id: jobs.id, status: jobs.status })
      .from(jobs)
      .where(and(eq(jobs.workspaceId, e.workspaceId), sql`upper(${jobs.code}) = ${code}`));
    if (j?.status === "open") jobId = j.id;
  }
  const r = await submitCaptured({
    workspaceId: e.workspaceId,
    channel: "whatsapp",
    externalId: e.externalId,
    jobId,
    poolId: jobId ? null : (cfg.defaultPoolId ?? null),
    resume: { filename: m.media.name ?? "whatsapp-cv", bytes: got.bytes },
    fields: { phone, fullName: usableName(m.name) },
    coverNote: m.text,
    referrer: "whatsapp",
    consentChannel: "whatsapp_cv",
    consentVersion: "whatsapp-cv-v1",
    consentProof,
  });
  if (!r.ok) throw new PermanentError(r.error);
  const draftId = r.duplicate
    ? null
    : await createDraft(db, {
        workspaceId: e.workspaceId,
        eventId: e.id,
        candidateId: r.candidateId,
        channel: "whatsapp",
        to: phone,
        template: "whatsapp_cv_received",
      });
  return {
    status: r.duplicate ? "duplicate" : "done",
    candidateId: r.candidateId,
    jobId,
    result: {
      application_id: r.applicationId,
      draft_id: draftId,
      phone_hash: phoneHash,
      reason: r.reason,
    },
  };
}

async function priorPrompt(db: Db, e: EventRow, phoneHash: string) {
  const [p] = await db
    .select({ id: captureEvents.id })
    .from(captureEvents)
    .where(
      and(
        eq(captureEvents.workspaceId, e.workspaceId),
        eq(captureEvents.channel, "whatsapp"),
        gte(captureEvents.receivedAt, new Date(Date.now() - 86_400_000)),
        sql`${captureEvents.result}->>'phone_hash' = ${phoneHash}`,
        sql`${captureEvents.result}->>'draft_id' is not null`,
        sql`${captureEvents.id} <> ${e.id}`,
      ),
    );
  return !!p;
}

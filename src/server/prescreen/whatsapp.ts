/**
 * The WhatsApp side of the pre-screen. The communication hub calls `prescreenOnInbound` for every new inbound WhatsApp message, AFTER it stored the
 * message and read STOP/START. So an opt-out is already on the ledger when we look; we only end the conversation. Voice notes are fetched from the
 * provider's media host (SSRF guarded), turned into text by the speech to text provider (the Phase 3 interface), and handled like typed answers.
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client";
import { prescreenSessions } from "../db/schema";
import { sttProvider } from "../transcripts/stt";
import { assertSafeUrl } from "../webhooks/ssrf";
import { log } from "../log";
import type { ParsedInbound } from "../comms/providers/types";
import type { InboundResult } from "../comms/inbound";
import { enqueueMessage } from "../comms/queue";
import { kickDispatch } from "../comms/inbox";
import { saidNo, saidYes } from "./consent";
import {
  completeSession,
  recordAnswer,
  recordConsent,
  sendQuestion,
  stopForCandidate,
  stopSession,
  thankYou,
} from "./service";

export type MediaFetcher = (
  url: string,
  headers: Record<string, string>,
) => Promise<{ status: number; bytes: Uint8Array; contentType?: string }>;
let fetcher: MediaFetcher | null = null;
/** Tests and demos replace the download with recorded fixtures. */
export const setPrescreenMediaFetcher = (f: MediaFetcher | null) => (fetcher = f);
export const MAX_VOICE_BYTES = 16 * 1024 * 1024;

const allowedHost = (host: string) => {
  const extra = (process.env.MAGNET_WHATSAPP_MEDIA_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return host === "gupshup.io" || host.endsWith(".gupshup.io") || extra.includes(host);
};

export async function fetchVoiceNote(url: string) {
  let u: URL;
  try {
    u = assertSafeUrl(url);
  } catch {
    throw new Error("The voice note address is not allowed");
  }
  if (u.protocol !== "https:" || !allowedHost(u.hostname.toLowerCase()))
    throw new Error("The voice note is not on the provider's media host");
  if (fetcher) return fetcher(url, {});
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(20_000) });
  if (Number(res.headers.get("content-length") ?? 0) > MAX_VOICE_BYTES)
    throw new Error("The voice note is too large");
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > MAX_VOICE_BYTES) throw new Error("The voice note is too large");
  return { status: res.status, bytes, contentType: res.headers.get("content-type") ?? undefined };
}

/** Voice note to text with the configured speech to text provider. Returns null when it cannot be read (the candidate is asked to type instead). */
export async function transcribeNote(
  db: Db,
  workspaceId: string,
  media: NonNullable<ParsedInbound["media"]>,
) {
  try {
    const got = await fetchVoiceNote(media.url);
    if (got.status >= 400) return null;
    const stt = await sttProvider(db, workspaceId);
    const t = await stt.transcribe({
      data: got.bytes,
      filename: "voice-note.ogg",
      contentType: (got.contentType ?? media.contentType ?? "audio/ogg").split(";")[0],
    });
    const text = t.segments
      .map((s) => s.text)
      .join(" ")
      .trim();
    return text
      ? { text, provider: stt.id, mock: stt.mock, durationSec: media.durationSec ?? t.durationSec }
      : null;
  } catch (e) {
    log.warn("prescreen voice note not read", {
      error: e instanceof Error ? e.message : String(e),
    });
    return null;
  }
}

async function say(db: Db, s: typeof prescreenSessions.$inferSelect, key: string, body: string) {
  await enqueueMessage(db, s.workspaceId, {
    candidateId: s.candidateId,
    channel: "whatsapp",
    purpose: "transactional",
    body,
    applicationId: s.applicationId,
    idempotencyKey: `prescreen:${key}:${s.id}`,
  });
  await kickDispatch();
}

export async function prescreenOnInbound(
  db: Db,
  workspaceId: string,
  m: ParsedInbound,
  r: InboundResult,
): Promise<string> {
  if (m.channel !== "whatsapp" || !r.candidateId || r.duplicate) return "ignored";
  if (r.intent === "stop") {
    const n = await stopForCandidate(db, workspaceId, r.candidateId, "stop");
    return n ? "stopped" : "ignored";
  }
  const [s] = await db
    .select()
    .from(prescreenSessions)
    .where(
      and(
        eq(prescreenSessions.workspaceId, workspaceId),
        eq(prescreenSessions.candidateId, r.candidateId),
        eq(prescreenSessions.channel, "whatsapp"),
        inArray(prescreenSessions.status, ["invited", "in_progress"]),
      ),
    )
    .orderBy(desc(prescreenSessions.createdAt))
    .limit(1);
  if (!s) return "ignored";
  if (s.expiresAt && s.expiresAt < new Date()) {
    await stopSession(db, s, "expired", "expired");
    return "expired";
  }
  const typed = (m.text ?? "").trim();
  if (s.status === "invited") {
    if (saidYes(typed)) {
      const u = await recordConsent(db, s, "whatsapp");
      if (u) await sendQuestion(db, u, 0);
      return "consented";
    }
    if (saidNo(typed)) {
      await stopSession(db, s, "declined", "declined");
      await say(
        db,
        s,
        "declined",
        "No problem. We will not ask any questions. Thank you for your time.",
      );
      return "declined";
    }
    await say(
      db,
      s,
      "remind",
      "Please reply YES to start the short questions, or STOP if you do not want messages from us.",
    );
    return "reminded";
  }
  // in progress: one answer per question
  const idx = s.currentIdx;
  let text = typed;
  let meta: Parameters<typeof recordAnswer>[4] = { mode: "text" };
  if (
    m.media &&
    /^(audio|video)\/|^application\/ogg|^text\/plain/.test(m.media.contentType.toLowerCase())
  ) {
    const t = await transcribeNote(db, workspaceId, m.media);
    if (!t) {
      await say(
        db,
        s,
        `novoice:${idx}`,
        "Sorry, we could not play that voice note. Could you type your answer, or send it again?",
      );
      return "voice_unreadable";
    }
    text = t.text;
    meta = { mode: "voice_note", sttProvider: t.provider, durationSec: t.durationSec };
  }
  if (!text) return "empty";
  const out = await recordAnswer(db, s, idx, text, meta);
  if (out === "duplicate") return "duplicate";
  if (out === "next") {
    const [fresh] = await db.select().from(prescreenSessions).where(eq(prescreenSessions.id, s.id));
    await sendQuestion(db, fresh, idx + 1);
    return "answered";
  }
  await completeSession(db, s.id);
  await thankYou(db, s);
  return "completed";
}

/**
 * Speech to text for uploaded audio and video (phone interviews). A provider interface with two implementations:
 *  - mock (ships, default): no network. If the "audio" is a text script it is read as one (tests and demos); real audio bytes get a clearly labelled
 *    placeholder transcript so nothing pretends to be speech recognition.
 *  - openai: through the AI gateway's transcribeAudio (whisper). It returns text only, so segments are cut at sentence ends with times spread over the
 *    audio length and no speaker names (label "Speaker"). A person maps the speakers to Interviewer and Candidate in the viewer.
 * Switch with the setting `transcripts.stt_provider` (Settings, Integrations > Speech to text) or STT_PROVIDER=openai. Real speech to text needs an OpenAI key.
 */
import type { Db } from "../db/client";
import { transcribeAudio } from "../ai/gateway";
import { getSetting } from "../services/settings";
import type { RawSegment, SpeechToText } from "./types";

export const STT_SETTING = "transcripts.stt_provider";
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const ACCEPTED = /^(audio|video)\/|^application\/ogg$|^text\/plain$/;

export function sentencesToSegments(
  text: string,
  durationSec: number,
  speaker: string | null,
): RawSegment[] {
  const parts = text
    .split(/(?<=[.!?।])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return [];
  const total = parts.reduce((n, p) => n + p.length, 0) || 1;
  const ms = Math.max(1, Math.round(durationSec * 1000));
  let at = 0;
  return parts.map((p) => {
    const start = Math.round((at / total) * ms);
    at += p.length;
    return { speaker, startMs: start, endMs: Math.round((at / total) * ms), text: p };
  });
}

/** Mock script format: lines like `Interviewer: question` / `Candidate: answer`, each turn lasting its word count times 0.4 s. */
export function scriptToSegments(script: string): RawSegment[] {
  const out: RawSegment[] = [];
  let t = 0;
  for (const line of script.replace(/\r/g, "").split("\n")) {
    const m = /^\s*([^:]{1,60}):\s+(.+)$/.exec(line);
    if (!m) continue;
    const d = Math.max(1500, m[2].split(/\s+/).length * 400);
    out.push({ speaker: m[1].trim(), startMs: t, endMs: t + d, text: m[2].trim() });
    t += d + 400;
  }
  return out;
}

export const mockStt: SpeechToText = {
  id: "mock",
  label: "Mock speech to text (no provider set)",
  mock: true,
  async transcribe(a) {
    const asText = a.contentType.startsWith("text/") ? new TextDecoder().decode(a.data) : "";
    const scripted = scriptToSegments(asText);
    if (scripted.length)
      return {
        segments: scripted,
        language: a.language ?? "en",
        durationSec: Math.round(scripted[scripted.length - 1].endMs / 1000),
      };
    const secs = Math.max(5, Math.round(a.data.length / 16_000));
    return {
      segments: [
        {
          speaker: "Speaker",
          startMs: 0,
          endMs: secs * 1000,
          text: "[mock transcript] Speech recognition is not set up, so this is a placeholder. Switch the speech to text provider to OpenAI in Integrations.",
        },
      ],
      language: a.language ?? null,
      durationSec: secs,
    };
  },
};

export function openAiStt(db: Db, workspaceId: string, userId?: string): SpeechToText {
  return {
    id: "openai",
    label: "OpenAI speech to text",
    mock: false,
    async transcribe(a) {
      const r = await transcribeAudio({ db, workspaceId, userId }, a);
      if (r.mock) return mockStt.transcribe(a);
      return {
        segments: sentencesToSegments(r.text, r.durationSeconds, "Speaker"),
        language: a.language ?? null,
        durationSec: Math.round(r.durationSeconds),
      };
    },
  };
}

export async function sttProvider(
  db: Db,
  workspaceId: string,
  userId?: string,
): Promise<SpeechToText> {
  const chosen = (
    (await getSetting(db, workspaceId, STT_SETTING)) ??
    process.env.STT_PROVIDER ??
    "mock"
  ).trim();
  return chosen === "openai" ? openAiStt(db, workspaceId, userId) : mockStt;
}

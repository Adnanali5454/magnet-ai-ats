/**
 * LMS (LiveKit rooms) transcripts. The LMS already stores each class or room transcript (its MCP tools `list_transcripts` and
 * `transcripts_fetch`): one "[mm:ss] Speaker: words" line per turn, plus a talk-time split. Magnet reads the same data over HTTP.
 * The HTTP path is NOT verified (the LMS team has not confirmed it): it is the connector setting `transcriptsPath` and the adapter refuses to run until
 * it is set. The request to the LMS team is in docs/requests/lms-for-magnet.md. Expected contract:
 * GET {baseUrl}{transcriptsPath}?sessionId=<room id>&includeText=true -> { rows: [{ sessionId, text, language?, durationSec? }], total }.
 */
import type { Http } from "../../calendar/types";
import { mergeAdjacent, parseLmsText } from "../parse";
import type { InterviewRef, SourceResult, TranscriptSource } from "../types";

export class LmsSource implements TranscriptSource {
  id = "lms" as const;
  constructor(
    private http: Http,
    private cfg: { baseUrl?: string; transcriptsPath?: string; apiKey?: string },
  ) {}
  async fetch(ref: InterviewRef): Promise<SourceResult> {
    if (!this.cfg.baseUrl || !this.cfg.transcriptsPath || !this.cfg.apiKey)
      return {
        kind: "unavailable",
        message:
          "LMS transcripts are not set up: add the LMS address, API key and transcripts path in Integrations (see docs/requests/lms-for-magnet.md).",
      };
    if (!ref.externalEventId)
      return { kind: "unavailable", message: "This interview has no LMS live room." };
    const url = `${this.cfg.baseUrl.replace(/\/$/, "")}${this.cfg.transcriptsPath}?sessionId=${encodeURIComponent(ref.externalEventId)}&includeText=true`;
    const res = await this.http(
      url,
      { headers: { authorization: `Bearer ${this.cfg.apiKey}` } },
      "lms_transcripts",
    );
    if (res.status === 401 || res.status === 403)
      return { kind: "unavailable", message: `The LMS refused the API key (HTTP ${res.status}).` };
    if (res.status === 404)
      return { kind: "pending", message: "The LMS has no transcript for this room yet." };
    if (res.status >= 400)
      return {
        kind: "pending",
        message: `The LMS answered HTTP ${res.status}. Trying again soon.`,
      };
    const body = (await res.json()) as {
      rows?: { sessionId?: string; text?: string; language?: string; durationSec?: number }[];
    };
    const row = (body.rows ?? []).find((r) => r.text && r.text.trim());
    if (!row) return { kind: "pending", message: "The LMS has not finished the transcript yet." };
    const segments = mergeAdjacent(parseLmsText(row.text!), 1500);
    if (!segments.length)
      return { kind: "pending", message: "The LMS transcript has no readable lines yet." };
    return {
      kind: "ready",
      transcript: {
        source: "lms",
        externalId: row.sessionId ?? ref.externalEventId,
        language: row.language ?? null,
        durationSec: row.durationSec ?? Math.round(segments[segments.length - 1].endMs / 1000),
        segments,
        recording: null,
      },
    };
  }
}

/**
 * Google Meet transcripts through the Meet REST API v2 (https://developers.google.com/workspace/meet/api/reference/rest/v2).
 * conferenceRecords (found by meeting code) -> transcripts -> entries, and participants for the speaker names. Entries are kept by Google for
 * 30 days after the meeting, so a fetch must happen inside that window. Artifacts exist only if recording or transcription was on in the
 * meeting. The account is interviews@example.com (owner decision): an OAuth grant of that account, or domain wide delegation acting as it.
 * Scope: meetings.space.readonly. The request and response shapes follow Google's published reference as of Oct 2026 and are NOT verified against a
 * live account (no key yet): the adapter is off until the Google Workspace connector is switched on, and tests use recorded fixtures.
 */
import type { Http } from "../../calendar/types";
import { overlapsWindow, providerCreated } from "../types";
import type { InterviewRef, SourceResult, TranscriptSource } from "../types";

export const MEET_SCOPE = "https://www.googleapis.com/auth/meetings.space.readonly";
const BASE = "https://meet.googleapis.com/v2";
const WINDOW_DAYS = 30;

interface ConferenceRecord {
  name: string;
  startTime?: string;
  endTime?: string;
}
interface Entry {
  name?: string;
  participant?: string;
  text?: string;
  languageCode?: string;
  startTime?: string;
  endTime?: string;
}
interface Participant {
  name: string;
  signedinUser?: { displayName?: string };
  anonymousUser?: { displayName?: string };
  phoneUser?: { displayName?: string };
}

export const meetingCodeOf = (url: string | null): string | null => {
  const m = /meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})/i.exec(url ?? "");
  return m ? m[1].toLowerCase() : null;
};

export class MeetSource implements TranscriptSource {
  id = "meet" as const;
  constructor(
    private http: Http,
    private token: () => Promise<string>,
    private now: () => number = Date.now,
  ) {}

  private async get<T>(path: string, action: string): Promise<{ status: number; body: T | null }> {
    const res = await this.http(
      `${BASE}${path}`,
      { headers: { authorization: `Bearer ${await this.token()}` } },
      action,
    );
    if (res.status >= 400) return { status: res.status, body: null };
    return { status: res.status, body: (await res.json()) as T };
  }

  private refuse(status: number): SourceResult | null {
    if (status === 401 || status === 403)
      return {
        kind: "unavailable",
        message:
          "Google refused access to the meeting records. Reconnect interviews@example.com with the Meet scope, or ask the Workspace admin to allow it (HTTP " +
          status +
          ").",
      };
    if (status === 429)
      return { kind: "pending", message: "Google asked us to slow down. Trying again soon." };
    if (status >= 500)
      return {
        kind: "pending",
        message: `Google had a problem (HTTP ${status}). Trying again soon.`,
      };
    return null;
  }

  async fetch(ref: InterviewRef): Promise<SourceResult> {
    if (!providerCreated(ref))
      return {
        kind: "unavailable",
        message:
          "This interview was not booked through Magnet's Google Meet connector, so its transcript cannot be fetched. Upload the recording or audio instead.",
      };
    const code = meetingCodeOf(ref.meetingUrl);
    if (!code) return { kind: "unavailable", message: "This interview has no Google Meet link." };
    if (ref.endsAt && this.now() - ref.endsAt.getTime() > WINDOW_DAYS * 86_400_000)
      return {
        kind: "unavailable",
        message:
          "Google keeps transcript entries for 30 days after the meeting. This one is older, so it can only be uploaded.",
      };
    const filter = encodeURIComponent(`space.meeting_code = "${code}"`);
    const recs = await this.get<{ conferenceRecords?: ConferenceRecord[] }>(
      `/conferenceRecords?filter=${filter}&pageSize=10`,
      "meet_records",
    );
    const bad = this.refuse(recs.status);
    if (bad) return bad;
    const all = (recs.body?.conferenceRecords ?? []).sort((a, b) =>
      (b.startTime ?? "").localeCompare(a.startTime ?? ""),
    );
    // only a conference that took place in this interview's time window counts (the room code can be reused)
    const list = all.filter((r) =>
      overlapsWindow(
        ref,
        r.startTime ? new Date(r.startTime) : null,
        r.endTime ? new Date(r.endTime) : null,
      ),
    );
    const rec = list[0];
    if (!rec && all.length)
      return {
        kind: "unavailable",
        message:
          "Google has meetings on this link, but none at the time of this interview, so nothing was imported.",
      };
    if (!rec) return { kind: "pending", message: "Google has no record of this meeting yet." };
    if (!rec.endTime) return { kind: "pending", message: "The meeting is still running." };

    const ts = await this.get<{ transcripts?: { name: string; state?: string }[] }>(
      `/${rec.name}/transcripts`,
      "meet_transcripts",
    );
    const bad2 = this.refuse(ts.status);
    if (bad2) return bad2;
    const tr = (ts.body?.transcripts ?? [])[0];
    if (!tr) {
      const ended = new Date(rec.endTime).getTime();
      return this.now() - ended < 15 * 60_000
        ? { kind: "pending", message: "Google is still preparing the transcript." }
        : {
            kind: "unavailable",
            message:
              "The meeting has no transcript. Recording and transcription must be turned on in the meeting (Google Workspace plans that include it only). Turn on auto transcription for interviews@example.com events or upload the audio.",
          };
    }
    if (tr.state === "STARTED")
      return { kind: "pending", message: "The transcript is still being written." };

    const names = new Map<string, string>();
    let pt: string | undefined;
    do {
      const r = await this.get<{ participants?: Participant[]; nextPageToken?: string }>(
        `/${rec.name}/participants?pageSize=100${pt ? `&pageToken=${encodeURIComponent(pt)}` : ""}`,
        "meet_participants",
      );
      for (const p of r.body?.participants ?? [])
        names.set(
          p.name,
          p.signedinUser?.displayName ??
            p.anonymousUser?.displayName ??
            p.phoneUser?.displayName ??
            "Participant",
        );
      pt = r.body?.nextPageToken;
    } while (pt);

    const base = new Date(rec.startTime ?? this.now()).getTime();
    const entries: Entry[] = [];
    let page: string | undefined;
    let guard = 0;
    do {
      const r = await this.get<{ transcriptEntries?: Entry[]; nextPageToken?: string }>(
        `/${tr.name}/entries?pageSize=100${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`,
        "meet_entries",
      );
      const bad3 = this.refuse(r.status);
      if (bad3) return bad3;
      if (r.status === 404)
        return {
          kind: "unavailable",
          message: "Google no longer holds the entries of this transcript (30 day limit).",
        };
      entries.push(...(r.body?.transcriptEntries ?? []));
      page = r.body?.nextPageToken;
    } while (page && ++guard < 200);
    if (!entries.length) return { kind: "pending", message: "The transcript has no entries yet." };
    return {
      kind: "ready",
      transcript: {
        source: "meet",
        externalId: tr.name,
        language: entries.find((e) => e.languageCode)?.languageCode ?? null,
        durationSec: Math.round((new Date(rec.endTime).getTime() - base) / 1000),
        segments: entries
          .filter((e) => e.text && e.startTime)
          .map((e) => {
            const s = Math.max(0, new Date(e.startTime!).getTime() - base);
            return {
              speaker: names.get(e.participant ?? "") ?? null,
              startMs: s,
              endMs: Math.max(s, new Date(e.endTime ?? e.startTime!).getTime() - base),
              text: e.text!.trim(),
            };
          }),
        recording: { externalId: rec.name, durationSec: null },
      },
    };
  }
}

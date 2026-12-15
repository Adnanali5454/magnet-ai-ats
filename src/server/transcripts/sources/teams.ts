/**
 * Microsoft Teams transcripts through Microsoft Graph: onlineMeetings (found by join URL) -> transcripts -> content as WebVTT with speaker tags.
 * Permission: OnlineMeetingTranscript.Read.All (application permission; the tenant needs an application access policy for the organizer). The
 * meeting must have been created as a calendar event. Tenant controls can answer 403: that is reported in plain words, never retried forever.
 * Shapes follow Microsoft's Graph v1.0 reference and are NOT verified against a live tenant (no key yet); tests use recorded fixtures.
 */
import type { Http } from "../../calendar/types";
import { parseVtt } from "../parse";
import { overlapsWindow, providerCreated } from "../types";
import type { InterviewRef, SourceResult, TranscriptSource } from "../types";

const GRAPH = "https://graph.microsoft.com/v1.0";

export class TeamsSource implements TranscriptSource {
  id = "teams" as const;
  constructor(
    private http: Http,
    private token: () => Promise<string>,
  ) {}
  private async get(path: string, action: string, accept = "application/json") {
    return this.http(
      `${GRAPH}${path}`,
      { headers: { authorization: `Bearer ${await this.token()}`, accept } },
      action,
    );
  }
  async fetch(ref: InterviewRef): Promise<SourceResult> {
    if (!providerCreated(ref))
      return {
        kind: "unavailable",
        message:
          "This interview was not booked through Magnet's Microsoft Teams connector, so its transcript cannot be fetched. Upload the recording or audio instead.",
      };
    if (!ref.organizerEmail)
      return {
        kind: "unavailable",
        message:
          "The organiser's mailbox is not known. Set the interviewer's calendar e-mail in My hours.",
      };
    if (!ref.meetingUrl)
      return { kind: "unavailable", message: "This interview has no Teams link." };
    const org = encodeURIComponent(ref.organizerEmail);
    const filter = encodeURIComponent(`JoinWebUrl eq '${ref.meetingUrl.replace(/'/g, "''")}'`);
    const m = await this.get(`/users/${org}/onlineMeetings?$filter=${filter}`, "teams_meeting");
    const denied = this.refuse(m.status);
    if (denied) return denied;
    const meeting = (
      (await m.json()) as {
        value?: { id: string; startDateTime?: string; endDateTime?: string }[];
      }
    ).value?.[0];
    if (!meeting)
      return { kind: "pending", message: "Teams has no online meeting for this link yet." };
    if (
      meeting.startDateTime &&
      !overlapsWindow(
        ref,
        new Date(meeting.startDateTime),
        meeting.endDateTime ? new Date(meeting.endDateTime) : null,
      )
    )
      return {
        kind: "unavailable",
        message:
          "The Teams meeting on this link is not at the time of this interview, so nothing was imported.",
      };
    const t = await this.get(
      `/users/${org}/onlineMeetings/${meeting.id}/transcripts`,
      "teams_transcripts",
    );
    const denied2 = this.refuse(t.status);
    if (denied2) return denied2;
    const list =
      ((await t.json()) as { value?: { id: string; createdDateTime?: string }[] }).value ?? [];
    const tr = list
      .filter((x) =>
        x.createdDateTime ? overlapsWindow(ref, new Date(x.createdDateTime), null) : true,
      )
      .sort((a, b) => (b.createdDateTime ?? "").localeCompare(a.createdDateTime ?? ""))[0];
    if (!tr)
      return ref.endsAt && Date.now() - ref.endsAt.getTime() < 20 * 60_000
        ? { kind: "pending", message: "Teams is still preparing the transcript." }
        : {
            kind: "unavailable",
            message:
              "The meeting has no transcript. Transcription must be turned on in the meeting, and the tenant must allow it.",
          };
    const c = await this.get(
      `/users/${org}/onlineMeetings/${meeting.id}/transcripts/${tr.id}/content?$format=text/vtt`,
      "teams_content",
      "text/vtt",
    );
    const denied3 = this.refuse(c.status);
    if (denied3) return denied3;
    const segments = parseVtt(await c.text());
    if (!segments.length)
      return { kind: "pending", message: "The transcript file is empty so far." };
    return {
      kind: "ready",
      transcript: {
        source: "teams",
        externalId: tr.id,
        language: null,
        durationSec: Math.round(segments[segments.length - 1].endMs / 1000),
        segments,
        recording: null,
      },
    };
  }
  private refuse(status: number): SourceResult | null {
    if (status === 403)
      return {
        kind: "unavailable",
        message:
          "Microsoft refused access to the transcript (HTTP 403). The tenant needs the OnlineMeetingTranscript.Read.All permission and an application access policy for the organiser, and transcription must be allowed by the meeting policy.",
      };
    if (status === 401)
      return {
        kind: "unavailable",
        message: "Microsoft refused the sign-in. Check the Microsoft 365 connector.",
      };
    if (status === 404) return { kind: "pending", message: "Teams does not have it yet." };
    if (status === 429 || status >= 500)
      return { kind: "pending", message: `Microsoft is busy (HTTP ${status}). Trying again soon.` };
    return null;
  }
}

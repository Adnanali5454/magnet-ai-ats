/** Transcript sources and speech to text: the contracts. Adapters live in sources/, speech to text in stt.ts. */
export type TranscriptSourceId = "meet" | "teams" | "lms" | "upload";
export const SOURCE_LABELS: Record<TranscriptSourceId, string> = {
  meet: "Google Meet",
  teams: "Microsoft Teams",
  lms: "LMS live room",
  upload: "Audio or video upload",
};
/** Meeting provider of an interview (interviews.provider) to transcript source. */
export const SOURCE_OF_PROVIDER: Record<string, TranscriptSourceId | undefined> = {
  google_meet: "meet",
  microsoft_teams: "teams",
  lms: "lms",
};

export interface RawSegment {
  speaker: string | null;
  startMs: number;
  endMs: number;
  text: string;
}

export interface FetchedTranscript {
  source: TranscriptSourceId;
  externalId: string;
  language?: string | null;
  durationSec?: number | null;
  segments: RawSegment[];
  /** a recording the provider also holds (we keep only the reference, not the file) */
  recording?: { externalId: string; durationSec?: number | null } | null;
}

/** What an adapter may answer: a transcript, "not yet" (the provider has not finished), or a reason it cannot (permissions, switched off). */
export type SourceResult =
  | { kind: "ready"; transcript: FetchedTranscript }
  | { kind: "pending"; message: string }
  | { kind: "unavailable"; message: string };

export interface InterviewRef {
  interviewId: string;
  workspaceId: string;
  meetingUrl: string | null;
  externalEventId: string | null;
  externalMeta: unknown;
  startsAt: Date | null;
  endsAt: Date | null;
  organizerEmail: string | null;
}

export interface TranscriptSource {
  id: TranscriptSourceId;
  fetch(ref: InterviewRef): Promise<SourceResult>;
}

export interface SpeechToText {
  id: string;
  label: string;
  mock: boolean;
  transcribe(audio: {
    data: Uint8Array;
    filename: string;
    contentType: string;
    language?: string;
  }): Promise<{ segments: RawSegment[]; language: string | null; durationSec: number }>;
}

/** True only for an event the meeting provider created itself (not a typed link, not the manual provider). */
export const providerCreated = (ref: Pick<InterviewRef, "externalEventId">) =>
  !!ref.externalEventId && !ref.externalEventId.startsWith("manual:");

/** The conference must overlap the interview window (with a margin for early joins and overruns); a recruiter-typed link cannot pull in another meeting. */
export function overlapsWindow(
  ref: Pick<InterviewRef, "startsAt" | "endsAt">,
  start: Date | null,
  end: Date | null,
): boolean {
  if (!ref.startsAt || !ref.endsAt || !start) return false;
  const lo = ref.startsAt.getTime() - 60 * 60_000;
  const hi = ref.endsAt.getTime() + 3 * 60 * 60_000;
  const s = start.getTime();
  const e = (end ?? start).getTime();
  return s <= hi && e >= lo;
}

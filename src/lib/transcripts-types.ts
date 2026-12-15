/** Shapes returned by the transcripts API (rest/routes-transcripts.ts), as the web app uses them. Type-only imports from the server. */
import type {
  getInsights,
  getTranscriptView,
  searchTranscripts,
  sourceStatus,
} from "@/server/transcripts/read";

type R<F extends (...a: never[]) => Promise<unknown>> = Awaited<ReturnType<F>>;
export type TranscriptView = R<typeof getTranscriptView>;
export type InsightsView = R<typeof getInsights>;
export type TranscriptSearch = R<typeof searchTranscripts>;
export type SourceStatus = R<typeof sourceStatus>;

export interface Evidence {
  key: string;
  label: string;
  score: number | null;
  confidence: number;
  evidence: { quote: string; seg: number; start_ms: number }[];
}
export interface Moment {
  seg: number;
  start_ms: number;
  kind: string;
  label: string;
  quote: string;
}
export interface TalkTime {
  interviewer_ms: number;
  candidate_ms: number;
  other_ms: number;
  candidate_share: number | null;
  ratio: number | null;
}
export interface Coverage {
  rows: {
    key: string;
    criterion: string;
    question: string;
    covered: boolean;
    seg: number | null;
  }[];
  covered: number;
  total: number;
  percent: number;
}

/** Speaker roles and talk time. Roles come from name matching (panel names, candidate name) and can be fixed by a person. */
import type { RawSegment } from "./types";

export type Role = "interviewer" | "candidate" | "other";
const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N} ]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
const tokens = (s: string) =>
  norm(s)
    .split(" ")
    .filter((t) => t.length > 1);

function similar(a: string, b: string): boolean {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.length || !tb.length) return false;
  const hit = ta.filter((t) => tb.includes(t)).length;
  return hit >= Math.min(ta.length, tb.length) && hit >= 1;
}

/** speaker label -> role. Unknown labels stay "other" until a person sets them. A generic label like "Speaker 1" is left alone. */
export function guessRoles(
  labels: string[],
  panel: string[],
  candidate: string,
  existing: Record<string, Role> = {},
): Record<string, Role> {
  const out: Record<string, Role> = {};
  for (const l of labels) {
    if (existing[l]) out[l] = existing[l];
    else if (panel.some((p) => similar(l, p))) out[l] = "interviewer";
    else if (similar(l, candidate)) out[l] = "candidate";
    else if (/\b(interviewer|recruiter|panelist|host)\b/i.test(l)) out[l] = "interviewer";
    else if (/guest|candidate|interviewee/i.test(l)) out[l] = "candidate";
    else out[l] = "other";
  }
  return out;
}

export interface TalkTime {
  interviewer_ms: number;
  candidate_ms: number;
  other_ms: number;
  /** candidate share of interviewer plus candidate speaking time, 0 to 1; null when nobody is labelled */
  candidate_share: number | null;
  /** interviewer : candidate, for example 0.8 means the interviewer talked 80% as much as the candidate */
  ratio: number | null;
  longest_candidate_turn_ms: number;
  longest_interviewer_turn_ms: number;
}
export function talkTime(
  segs: { speakerRole: Role | string | null; startMs: number; endMs: number }[],
): TalkTime {
  let i = 0;
  let c = 0;
  let o = 0;
  let lc = 0;
  let li = 0;
  for (const s of segs) {
    const d = Math.max(0, s.endMs - s.startMs);
    if (s.speakerRole === "interviewer") {
      i += d;
      li = Math.max(li, d);
    } else if (s.speakerRole === "candidate") {
      c += d;
      lc = Math.max(lc, d);
    } else o += d;
  }
  const tot = i + c;
  return {
    interviewer_ms: i,
    candidate_ms: c,
    other_ms: o,
    candidate_share: tot ? Math.round((c / tot) * 1000) / 1000 : null,
    ratio: c ? Math.round((i / c) * 100) / 100 : null,
    longest_candidate_turn_ms: lc,
    longest_interviewer_turn_ms: li,
  };
}

export const withRoles = <T extends RawSegment>(segs: T[], map: Record<string, Role>) =>
  segs.map((s) => ({
    ...s,
    speakerRole: (s.speaker ? (map[s.speaker] ?? "other") : "other") as Role,
  }));

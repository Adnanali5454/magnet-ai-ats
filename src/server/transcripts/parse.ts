/** Parsers for provider transcript formats: WebVTT with voice tags (Teams) and "[mm:ss] Speaker: words" lines (LMS). */
import type { RawSegment } from "./types";

const ts = (s: string): number => {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/.exec(s.trim());
  if (!m) return NaN;
  return (
    (Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000 +
    Number((m[4] ?? "0").padEnd(3, "0"))
  );
};
const decode = (t: string) =>
  t
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

/** WebVTT as Graph returns it: cues like `00:00:01.000 --> 00:00:04.000` then `<v Speaker Name>words</v>`. Cue text without a voice tag has no speaker. */
export function parseVtt(vtt: string): RawSegment[] {
  const out: RawSegment[] = [];
  const blocks = vtt.replace(/\r/g, "").split(/\n{2,}/);
  for (const b of blocks) {
    const lines = b.split("\n").filter(Boolean);
    const at = lines.findIndex((l) => l.includes("-->"));
    if (at < 0) continue;
    const [a, z] = lines[at].split("-->").map((x) => x.trim().split(/\s+/)[0]);
    const start = ts(a);
    const end = ts(z);
    if (Number.isNaN(start) || Number.isNaN(end)) continue;
    const body = lines.slice(at + 1).join(" ");
    const v = /<v(?:\.[^\s>]+)?\s+([^>]+)>/.exec(body);
    const text = decode(body);
    if (!text) continue;
    out.push({
      speaker: v ? decode(v[1]) : null,
      startMs: start,
      endMs: Math.max(end, start),
      text,
    });
  }
  return out;
}

/** `[mm:ss] Speaker: words` (or `[h:mm:ss]`). The end of a line is the start of the next one; the last line gets a few seconds. */
export function parseLmsText(text: string): RawSegment[] {
  const rows: { start: number; speaker: string | null; text: string }[] = [];
  for (const line of text.replace(/\r/g, "").split("\n")) {
    const m = /^\[((?:\d+:)?\d{1,2}:\d{2})\]\s*(?:([^:]{1,80}):\s+)?(.+)$/.exec(line.trim());
    if (!m) continue;
    const start = ts(m[1]);
    if (Number.isNaN(start)) continue;
    rows.push({ start, speaker: m[2]?.trim() ?? null, text: m[3].trim() });
  }
  return rows.map((r, i) => ({
    speaker: r.speaker,
    startMs: r.start,
    endMs: Math.max(
      r.start,
      rows[i + 1]?.start ?? r.start + Math.min(8000, 400 * r.text.split(/\s+/).length),
    ),
    text: r.text,
  }));
}

/** Merges neighbouring segments of the same speaker that follow each other closely (provider captions come one sentence at a time). */
export function mergeAdjacent(segs: RawSegment[], gapMs = 2500, maxChars = 900): RawSegment[] {
  const out: RawSegment[] = [];
  for (const s of segs) {
    const last = out[out.length - 1];
    if (
      last &&
      last.speaker === s.speaker &&
      s.startMs - last.endMs <= gapMs &&
      last.text.length + s.text.length < maxChars
    )
      out[out.length - 1] = {
        ...last,
        endMs: Math.max(last.endMs, s.endMs),
        text: `${last.text} ${s.text}`,
      };
    else out.push({ ...s });
  }
  return out;
}

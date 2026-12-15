/** Assessments: shared types and pure maths (grading, negative marking, typing, similarity, seeded draws). Browser safe, no server imports. */

export const QUESTION_TYPES = [
  "mcq_single",
  "mcq_multiple",
  "situational",
  "short_answer",
  "long_answer",
  "case_study",
  "typing",
  "coding",
  "whiteboard",
  "figma_link",
  "file_upload",
  "video_answer",
  "audio_answer",
  "take_home",
] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

export const TYPE_LABELS: Record<QuestionType, string> = {
  mcq_single: "Multiple choice (one answer)",
  mcq_multiple: "Multiple choice (many answers)",
  situational: "Situational (best response)",
  short_answer: "Short answer",
  long_answer: "Long answer",
  case_study: "Case study",
  typing: "Typing test",
  coding: "Coding",
  whiteboard: "Whiteboard (design)",
  figma_link: "Figma link",
  file_upload: "File upload",
  video_answer: "Video answer",
  audio_answer: "Audio answer",
  take_home: "Take-home assignment",
};

/** Graded by the server without AI. */
export const OBJECTIVE_TYPES: readonly QuestionType[] = [
  "mcq_single",
  "mcq_multiple",
  "situational",
  "typing",
];
/** Graded by an AI suggestion that a person confirms. */
export const AI_GRADED_TYPES: readonly QuestionType[] = [
  "short_answer",
  "long_answer",
  "case_study",
  "whiteboard",
  "figma_link",
  "take_home",
];
export const MANUAL_TYPES: readonly QuestionType[] = [
  "file_upload",
  "video_answer",
  "audio_answer",
];

export const DIFFICULTIES = ["easy", "medium", "hard"] as const;

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Score of an objective choice question. Single: right = points, blank = 0, wrong = -points * negative.
 * Multiple: raw = (right picks - wrong picks) / number of correct options; raw >= 0 earns raw * points, raw < 0 costs -raw * points * negative.
 * With negative = 0 nothing is ever below zero.
 */
export function scoreChoice(
  type: "mcq_single" | "mcq_multiple",
  correct: readonly string[],
  picked: readonly string[],
  points: number,
  negative: number,
): number {
  const key = new Set(correct);
  const pick = [...new Set(picked)];
  if (!pick.length) return 0;
  if (type === "mcq_single") {
    return pick.length === 1 && key.has(pick[0]) ? points : -round2(points * negative);
  }
  const tp = pick.filter((p) => key.has(p)).length;
  const fp = pick.length - tp;
  const raw = (tp - fp) / Math.max(1, key.size);
  return raw >= 0 ? round2(raw * points) : -round2(-raw * points * negative);
}

/** Situational question: the picked response earns its share (0 to 100 percent) of the points. Nothing picked scores 0. */
export function scoreSituational(
  shares: Readonly<Record<string, number>>,
  picked: readonly string[],
  points: number,
): number {
  const p = picked[0];
  if (p == null) return 0;
  const share = Math.max(0, Math.min(100, Number(shares[p] ?? 0)));
  return round2((share / 100) * points);
}

/** Characters that match the passage position by position, and the words per minute from them (standard: 5 characters = 1 word). */
export function typingMetrics(passage: string, typed: string, elapsedMs: number) {
  const n = Math.min(passage.length, typed.length);
  let right = 0;
  for (let i = 0; i < n; i++) if (passage[i] === typed[i]) right++;
  const accuracy = typed.length ? right / typed.length : 0;
  const minutes = Math.max(elapsedMs, 1000) / 60000;
  return {
    wpm: round2(right / 5 / minutes),
    grossWpm: round2(typed.length / 5 / minutes),
    accuracy: round2(accuracy * 100),
    typedChars: typed.length,
  };
}

/** Typing score: full points when both the speed and accuracy bars are met, else scaled by the weaker of the two ratios. */
export function scoreTyping(
  m: { wpm: number; accuracy: number },
  key: { min_wpm?: number; min_accuracy?: number },
  points: number,
): number {
  const w = key.min_wpm && key.min_wpm > 0 ? Math.min(1, m.wpm / key.min_wpm) : 1;
  const a =
    key.min_accuracy && key.min_accuracy > 0 ? Math.min(1, m.accuracy / key.min_accuracy) : 1;
  return round2(points * Math.min(w, a));
}

export interface SectionScore {
  section_id: string;
  title: string;
  score: number;
  max: number;
}
/** Percent of the maximum, never below 0 (negative marking cannot push the total under zero). */
export function percentOf(score: number, max: number): number {
  if (max <= 0) return 0;
  return round2(Math.min(100, Math.max(0, (score / max) * 100)));
}

// ---------- seeded randomness (a candidate's draw is reproducible from the attempt id) ----------
export function seeded(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function shuffled<T>(items: readonly T[], rnd: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---------- integrity signals (signals only, never proof) ----------
export function normaliseText(t: string): string {
  return t
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
function shingles(t: string, k = 3): Set<string> {
  const w = normaliseText(t).split(" ").filter(Boolean);
  const s = new Set<string>();
  if (w.length < k) {
    if (w.length) s.add(w.join(" "));
    return s;
  }
  for (let i = 0; i <= w.length - k; i++) s.add(w.slice(i, i + k).join(" "));
  return s;
}
/** 0 to 1: share of 3-word shingles two answers have in common (Jaccard). */
export function similarity(a: string, b: string): number {
  const x = shingles(a);
  const y = shingles(b);
  if (!x.size || !y.size) return 0;
  let inter = 0;
  for (const s of x) if (y.has(s)) inter++;
  return inter / (x.size + y.size - inter);
}
/** Code similarity ignores comments, spacing and the names of variables (identifiers are replaced by one token). */
export function codeFingerprint(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|\s)(\/\/|#).*$/gm, " ")
    .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, "S")
    .replace(
      /\b(?!(?:if|else|for|while|return|def|function|class|int|let|const|var|print|in|of|import|from|public|static|void|new|and|or|not|elif|try|except|catch|break|continue)\b)[A-Za-z_]\w*/g,
      "v",
    )
    .replace(/\s+/g, " ")
    .trim();
}
export function codeSimilarity(a: string, b: string): number {
  const x = codeFingerprint(a).split(" ");
  const y = codeFingerprint(b).split(" ");
  const grams = (w: string[]) => {
    const s = new Set<string>();
    for (let i = 0; i + 4 <= w.length; i++) s.add(w.slice(i, i + 4).join(" "));
    return s;
  };
  const p = grams(x);
  const q = grams(y);
  if (!p.size || !q.size) return 0;
  let inter = 0;
  for (const s of p) if (q.has(s)) inter++;
  return inter / (p.size + q.size - inter);
}

const AI_PHRASES = [
  "as an ai",
  "language model",
  "delve into",
  "it is important to note",
  "in conclusion",
  "furthermore",
  "moreover",
  "in today's fast-paced",
  "navigate the complexities",
  "rich tapestry",
  "multifaceted",
  "plays a crucial role",
  "it's worth noting",
  "comprehensive understanding",
  "leverage",
  "holistic approach",
  "ever-evolving",
  "stakeholders",
  "testament to",
];
/**
 * A rough 0 to 1 signal that a free text answer reads like generated text: stock phrases, very even sentence lengths, a long answer written
 * with almost no corrections. It is a SIGNAL for a person to look at, never proof, and it never lowers a score on its own.
 */
export function aiWrittenSignal(text: string, opts: { pasted?: boolean } = {}): number {
  const t = text.trim();
  const words = t.split(/\s+/).filter(Boolean).length;
  if (words < 40) return 0;
  const lower = t.toLowerCase();
  const phrases = AI_PHRASES.filter((p) => lower.includes(p)).length;
  const sentences = t.split(/(?<=[.!?])\s+/).filter((s) => s.split(/\s+/).length > 3);
  let even = 0;
  if (sentences.length >= 4) {
    const lens = sentences.map((s) => s.split(/\s+/).length);
    const mean = lens.reduce((x, y) => x + y, 0) / lens.length;
    const sd = Math.sqrt(lens.reduce((x, y) => x + (y - mean) ** 2, 0) / lens.length);
    even = sd / Math.max(1, mean) < 0.25 ? 1 : 0;
  }
  const paragraphs = t.split(/\n{2,}/).length;
  const structure = paragraphs >= 3 && /^\s*(?:[-*]|\d+[.)])\s/m.test(t) ? 0.5 : 0;
  const score = Math.min(
    1,
    phrases * 0.18 + even * 0.3 + structure * 0.3 + (opts.pasted ? 0.3 : 0),
  );
  return round2(score);
}

export interface IntegrityFlag {
  key: string;
  severity: "info" | "warn";
  label: string;
  detail: string;
}

/** Languages a coding question can allow (the server maps each to its Judge0 id). */
export const CODE_LANGUAGES: readonly { key: string; label: string }[] = [
  { key: "python", label: "Python 3" },
  { key: "javascript", label: "JavaScript (Node.js)" },
  { key: "typescript", label: "TypeScript" },
  { key: "java", label: "Java" },
  { key: "cpp", label: "C++" },
  { key: "c", label: "C" },
  { key: "csharp", label: "C#" },
  { key: "go", label: "Go" },
  { key: "ruby", label: "Ruby" },
  { key: "rust", label: "Rust" },
  { key: "php", label: "PHP" },
  { key: "kotlin", label: "Kotlin" },
  { key: "swift", label: "Swift" },
  { key: "sql", label: "SQL (SQLite)" },
  { key: "bash", label: "Bash" },
];

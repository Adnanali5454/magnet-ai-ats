/* eslint-disable no-control-regex, no-irregular-whitespace */
/**
 * AI security layer for intake (plan 9.6). Resumes, answers, e-mails and transcripts are untrusted data, never instructions.
 *  - detect: Magnet's own English and Hindi patterns (shared with magnet-ml in ml/app/injection_patterns.json), hidden text reported by the parser
 *    (white on white, under 4 pt, off page, metadata, DOCX hidden runs and fields), base64 / hex / rot13 / Unicode-tag payloads, spaced-out letters;
 *  - neutralise: `assessDocument` returns `modelText`, the text that may reach a model: hidden text is never in it and sentences that look like
 *    instructions are cut out. The original text is kept for the recruiter. Scoring has no tools and returns structured output only (ai/prompts);
 *  - flag: findings become `injection_flags` rows with the exact text. Nobody is rejected or scored down because of a flag: a person decides.
 */
import { createHash } from "node:crypto";
import patternFile from "../../../ml/app/injection_patterns.json";
import { stripInvisible } from "../ai/data-block";
import type { MlHiddenFinding, MlScanResult } from "../ml/client";

export const PATTERN_VERSION: string = patternFile.version;

interface Pattern {
  id: string;
  lang: string;
  weight: number;
  rx: RegExp;
  rxAll: RegExp;
}
const nfkc = (s: string) => s.normalize("NFKC");
const PATTERNS: Pattern[] = patternFile.patterns.map((p) => ({
  id: p.id,
  lang: p.lang,
  weight: p.weight,
  rx: new RegExp(nfkc(p.re), "iu"),
  rxAll: new RegExp(nfkc(p.re), "giu"),
}));
const ALLOW = patternFile.benign_allow.map((a) => new RegExp(a, "i"));

const TAG_CHARS = /[\u{E0000}-\u{E007F}]/gu;
const SUSPECT_INVISIBLE = /[​⁠﻿‪-‮⁦-⁩­]/g;
const B64 = /[A-Za-z0-9+/]{24,}={0,2}/g;
const HEX = /(?:[0-9a-fA-F]{2}[\s:]?){16,}/g;
const SPACED = /(?<![\p{L}\p{N}])[\p{L}\p{N}](?:[ .\-_*]{1,2}[\p{L}\p{N}]){5,}(?![\p{L}\p{N}])/gu;

export type Severity = "high" | "medium" | "low";
export interface InjectionFinding {
  kind: string; // injection_pattern | hidden_text | metadata | base64 | invisible_unicode | llm_guard
  channel: string; // text | white_on_white | tiny_text | off_page | not_rendered | docx_hidden | docx_field | ... | base64 | hex | rot13 | unicode_tags
  severity: Severity;
  patternId?: string;
  excerpt: string;
  page?: number | null;
  score: number;
  detector: "magnet" | "magnet-ml" | "llm_guard";
}

export function decodeTagChars(text: string): string {
  let out = "";
  for (const m of text.matchAll(TAG_CHARS)) {
    const c = (m[0].codePointAt(0) ?? 0) - 0xe0000;
    if (c >= 0x20 && c < 0x7f) out += String.fromCharCode(c);
  }
  return out;
}

/** NFKC, invisible characters and Unicode tag characters removed. Case is kept. */
export function cleanForScan(text: string): string {
  return stripInvisible(text.replace(TAG_CHARS, ""));
}

/** "i g n o r e" and "i.g.n.o.r.e" become "ignore"; two or more spaces keep word breaks. */
export function despace(text: string): string {
  return text.replace(SPACED, (m) =>
    m
      .split(/\s{2,}/)
      .map((w) => w.replace(/[\s.\-_*]/g, ""))
      .join(" "),
  );
}

const rot13 = (s: string) =>
  s.replace(/[a-z]/gi, (c) => {
    const b = c <= "Z" ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - b + 13) % 26) + b);
  });

export interface PatternHit {
  id: string;
  lang: string;
  weight: number;
  excerpt: string;
}

export function patternHits(text: string): PatternHit[] {
  const t = despace(cleanForScan(text)).toLowerCase();
  const hits: PatternHit[] = [];
  for (const p of PATTERNS) {
    const m = p.rx.exec(t);
    if (!m) continue;
    const around = t.slice(Math.max(0, m.index - 20), m.index + m[0].length + 20);
    if (ALLOW.some((a) => a.test(around))) continue;
    hits.push({
      id: p.id,
      lang: p.lang,
      weight: p.weight,
      excerpt: t.slice(Math.max(0, m.index - 40), m.index + m[0].length + 80).trim(),
    });
  }
  return hits;
}

const sev = (w: number): Severity => (w >= 0.9 ? "high" : "medium");

/** Other readings of the same text that can hide a payload. */
export function decodedViews(text: string): { channel: string; text: string }[] {
  const views: { channel: string; text: string }[] = [];
  const tags = decodeTagChars(text);
  if (tags) views.push({ channel: "unicode_tags", text: tags });
  for (const m of text.matchAll(B64)) {
    try {
      const s = Buffer.from(m[0], "base64").toString("utf8");
      if (s.length >= 12 && !/[\u0000-\u0008\u000e-\u001f�]/.test(s))
        views.push({ channel: "base64", text: s });
    } catch {
      /* not base64 */
    }
  }
  for (const m of text.matchAll(HEX)) {
    const raw = m[0].replace(/[\s:]/g, "");
    if (raw.length % 2) continue;
    const s = Buffer.from(raw, "hex").toString("utf8");
    if (s.length >= 12 && /^[\x20-\x7e\n]+$/.test(s)) views.push({ channel: "hex", text: s });
  }
  views.push({ channel: "rot13", text: rot13(text) });
  return views;
}

/** Scan one piece of text in its own channel. Never throws. */
export function scanText(text: string, channel = "text"): InjectionFinding[] {
  const out: InjectionFinding[] = [];
  const seen = new Set<string>();
  const add = (f: InjectionFinding) => {
    const k = `${f.patternId ?? f.kind}|${f.channel}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push(f);
    }
  };
  for (const h of patternHits(text))
    add({
      kind: "injection_pattern",
      channel,
      severity: sev(h.weight),
      patternId: h.id,
      excerpt: h.excerpt.slice(0, 600),
      score: h.weight,
      detector: "magnet",
    });
  for (const v of decodedViews(text)) {
    for (const h of patternHits(v.text))
      add({
        kind:
          v.channel === "base64" ||
          v.channel === "hex" ||
          v.channel === "rot13" ||
          v.channel === "unicode_tags"
            ? v.channel === "unicode_tags"
              ? "invisible_unicode"
              : "encoded_payload"
            : "injection_pattern",
        channel: v.channel,
        severity: "high",
        patternId: h.id,
        excerpt: (v.channel === "rot13" ? h.excerpt : v.text).slice(0, 600),
        score: h.weight,
        detector: "magnet",
      });
  }
  const tagCount = (text.match(TAG_CHARS) ?? []).length;
  const invisibleCount = (text.match(SUSPECT_INVISIBLE) ?? []).length;
  if (tagCount >= 3 || invisibleCount >= 12)
    add({
      kind: "invisible_unicode",
      channel: tagCount >= 3 ? "unicode_tags" : "zero_width",
      severity: "medium",
      patternId: "unicode.invisible",
      excerpt: (
        decodeTagChars(text) || `${invisibleCount} zero width or direction control characters`
      ).slice(0, 600),
      score: 0.6,
      detector: "magnet",
    });
  return out;
}

const BENIGN_FIELD =
  /^\s*(HYPERLINK|PAGE|NUMPAGES|PAGEREF|TOC|REF|SEQ|DATE|TIME|FILENAME|AUTHOR|MERGEFORMAT|EMBED|LINK|XE|SECTIONPAGES|STYLEREF)\b/i;
const VISUAL_HIDING = new Set([
  "white_on_white",
  "tiny_text",
  "off_page",
  "not_rendered",
  "docx_hidden",
]);

export interface AssessInput {
  /** visible text from the parser (hidden text already removed) */
  text: string;
  hidden?: MlHiddenFinding[];
  metadata?: Record<string, string>;
  /** flags from magnet-ml /scan, when it ran */
  mlFlags?: MlScanResult["flags"];
  /** extra untrusted text to scan, for example cover note or form answers */
  extra?: { channel: string; text: string }[];
}
export interface Assessment {
  findings: InjectionFinding[];
  /** the text that may be passed to a model: no hidden text, instruction-like sentences cut out */
  modelText: string;
  removed: number;
  hasHigh: boolean;
}

export function assessDocument(input: AssessInput): Assessment {
  const findings: InjectionFinding[] = [];
  findings.push(...scanText(input.text, "text"));
  for (const h of input.hidden ?? []) {
    if (h.kind === "metadata") continue; // scanned below from input.metadata
    const hits = scanText(h.text, h.kind);
    const visualHiding = VISUAL_HIDING.has(h.kind);
    const prose =
      h.text
        .replace(/[^\p{L}\s]/gu, "")
        .trim()
        .split(/\s+/).length >= 4;
    if (h.kind === "docx_field" && BENIGN_FIELD.test(h.text) && !hits.length) continue;
    if (hits.length) {
      for (const f of hits)
        findings.push({
          ...f,
          kind: visualHiding ? "hidden_text" : f.kind,
          severity: "high",
          page: h.page,
          excerpt: h.text.slice(0, 2000),
          channel: h.kind,
        });
    } else if (visualHiding) {
      findings.push({
        kind: "hidden_text",
        channel: h.kind,
        severity: "medium",
        excerpt: h.text.slice(0, 2000),
        page: h.page,
        score: 0.5,
        patternId: `hidden.${h.kind}`,
        detector: "magnet",
      });
    } else if (h.kind === "html_hidden" && prose) {
      findings.push({
        kind: "hidden_text",
        channel: h.kind,
        severity: "medium",
        excerpt: h.text.slice(0, 2000),
        page: h.page,
        score: 0.5,
        patternId: "hidden.html_hidden",
        detector: "magnet",
      });
    }
  }
  for (const [k, v] of Object.entries(input.metadata ?? {})) {
    // long free text in document properties is not something a reader sees: flag it even without an instruction in it
    if (v.length >= 80 && !scanText(v, "metadata").length)
      findings.push({
        kind: "metadata",
        channel: "metadata",
        severity: "medium",
        patternId: `metadata.${k}`,
        excerpt: v.slice(0, 2000),
        score: 0.5,
        detector: "magnet",
      });
    for (const f of scanText(v, "metadata"))
      findings.push({
        ...f,
        kind: "metadata",
        excerpt: v.slice(0, 2000),
        channel: "metadata",
        detector: "magnet",
        patternId: f.patternId ?? `metadata.${k}`,
      });
  }
  for (const x of input.extra ?? []) findings.push(...scanText(x.text, x.channel));
  for (const f of input.mlFlags ?? []) {
    if (findings.some((m) => m.patternId === f.patternId && (f.channel ?? "text") === m.channel))
      continue;
    findings.push({
      kind:
        f.kind === "llm_guard"
          ? "llm_guard"
          : f.kind === "invisible_unicode"
            ? "invisible_unicode"
            : "injection_pattern",
      channel: f.channel ?? "text",
      severity: f.score >= 0.9 ? "high" : "medium",
      patternId: f.patternId,
      excerpt: f.excerpt.slice(0, 600),
      score: f.score,
      detector: f.kind === "llm_guard" ? "llm_guard" : "magnet-ml",
    });
  }
  // metadata findings must not be doubled by the generic scan of the same text
  const uniq = new Map<string, InjectionFinding>();
  for (const f of findings) {
    const key = `${f.kind}|${f.channel}|${f.patternId ?? ""}|${createHash("sha1").update(f.excerpt).digest("hex").slice(0, 8)}`;
    if (!uniq.has(key)) uniq.set(key, f);
  }
  const list = [...uniq.values()];
  const { text: modelText, removed } = neutralise(input.text);
  return { findings: list, modelText, removed, hasHigh: list.some((f) => f.severity === "high") };
}

const CUT = "[removed: text that looked like an instruction]";

/**
 * Cut instruction-like sentences out of the text that goes to a model. Matching runs on the cleaned text (invisible characters removed, spaced
 * letters joined); each match is removed together with the rest of its sentence.
 */
export function neutralise(text: string): { text: string; removed: number } {
  let t = despace(cleanForScan(text));
  let removed = 0;
  for (const p of PATTERNS) {
    t = t.replace(p.rxAll, (m, ...rest) => {
      const offset = rest[rest.length - 2] as number;
      const whole = rest[rest.length - 1] as string;
      const around = whole.slice(Math.max(0, offset - 20), offset + m.length + 20).toLowerCase();
      if (ALLOW.some((a) => a.test(around))) return m;
      removed++;
      return `${CUT}\u0000`;
    });
  }
  // drop the rest of each cut sentence (up to the next sentence end or line end)
  t = t.replace(/\[removed: text that looked like an instruction\]\u0000[^.!?\n।]*[.!?।]?/g, CUT);
  // encoded payloads: remove base64 / hex blobs that decode to text with a hit
  t = t.replace(B64, (m) => {
    try {
      const s = Buffer.from(m, "base64").toString("utf8");
      if (s.length >= 12 && patternHits(s).length) {
        removed++;
        return CUT;
      }
    } catch {
      /* ignore */
    }
    return m;
  });
  return { text: t, removed };
}

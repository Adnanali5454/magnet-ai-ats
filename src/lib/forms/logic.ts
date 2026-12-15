/**
 * Magnet Forms logic engine: conditions, visibility, jumps, recall, scoring, knock-outs, endings and answer validation.
 * Pure and browser safe. The public page runs it for a smooth experience; the server runs it again on every save and submit and trusts
 * nothing the browser computed. Jumps only go forward (or to an ending), so a walk always ends.
 */
import type {
  Answers,
  Condition,
  Ending,
  FormDefinition,
  LeafCondition,
  Option,
  Question,
} from "./types";
import { DISPLAY_ONLY } from "./consts";

// ---- text helpers ---------------------------------------------------------------------------------------------------------------
/* eslint-disable no-control-regex */
const INVISIBLE = new RegExp(
  "[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F\\u00AD\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064\\u2066-\\u206F\\uFEFF\\uFFF9-\\uFFFB]|[\\u{E0000}-\\u{E007F}]",
  "gu",
);
/* eslint-enable no-control-regex */
export const cleanText = (s: unknown, max = 5000): string =>
  typeof s === "string" ? s.normalize("NFKC").replace(INVISIBLE, "").trim().slice(0, max) : "";

// ---- structure ------------------------------------------------------------------------------------------------------------------
/** Every question including group children, in order. */
export function allQuestions(def: Pick<FormDefinition, "questions">): Question[] {
  const out: Question[] = [];
  for (const q of def.questions) {
    out.push(q);
    for (const c of q.children ?? []) out.push(c);
  }
  return out;
}
export const findQuestion = (def: Pick<FormDefinition, "questions">, id: string) =>
  allQuestions(def).find((q) => q.id === id);

// ---- context --------------------------------------------------------------------------------------------------------------------
export interface Ctx {
  answers: Answers;
  hidden: Record<string, string>;
  vars: Record<string, number>;
  score: number;
  knockouts: number;
}
export const emptyCtx = (hidden: Record<string, string> = {}): Ctx => ({
  answers: {},
  hidden,
  vars: {},
  score: 0,
  knockouts: 0,
});

const isEmpty = (v: unknown): boolean => {
  if (v === undefined || v === null) return true;
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return Object.keys(v as object).length === 0;
  return false;
};

function refValue(ref: string, ctx: Ctx): unknown {
  if (ref === "score") return ctx.score;
  if (ref === "knockouts") return ctx.knockouts;
  if (ref.startsWith("hidden.")) return ctx.hidden[ref.slice(7)];
  if (ref.startsWith("var.")) return ctx.vars[ref.slice(4)];
  return ctx.answers[ref];
}
const num = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean") return null;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};
const norm = (v: unknown): string =>
  typeof v === "boolean"
    ? v
      ? "yes"
      : "no"
    : String(v ?? "")
        .trim()
        .toLowerCase();
/** An answer as the plain strings a condition compares with (option ids, text, yes/no). */
function atoms(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(norm);
  if (v && typeof v === "object") return Object.values(v as object).map(norm);
  return [norm(v)];
}

export function evalLeaf(c: LeafCondition, ctx: Ctx): boolean {
  const v = refValue(c.ref, ctx);
  const target = c.value;
  switch (c.op) {
    case "is_empty":
      return isEmpty(v);
    case "not_empty":
      return !isEmpty(v);
    case "equals":
      if (Array.isArray(target)) return atoms(v).some((a) => target.map(norm).includes(a));
      if (num(v) !== null && num(target) !== null && !Array.isArray(v))
        return num(v) === num(target);
      return atoms(v).includes(norm(target));
    case "not_equals":
      return !evalLeaf({ ...c, op: "equals" }, ctx);
    case "in": {
      const set = (Array.isArray(target) ? target : [target]).map(norm);
      return atoms(v).some((a) => set.includes(a));
    }
    case "contains":
      return atoms(v).some((a) => a.includes(norm(target)) && norm(target) !== "");
    case "not_contains":
      return !evalLeaf({ ...c, op: "contains" }, ctx);
    case "starts_with":
      return atoms(v).some((a) => a.startsWith(norm(target)) && norm(target) !== "");
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const a = num(v);
      const b = num(target);
      if (a === null || b === null) return false;
      return c.op === "gt" ? a > b : c.op === "gte" ? a >= b : c.op === "lt" ? a < b : a <= b;
    }
    case "between": {
      const a = num(v);
      const [lo, hi] = Array.isArray(target) ? [num(target[0]), num(target[1])] : [null, null];
      return a !== null && lo !== null && hi !== null && a >= lo && a <= hi;
    }
    default:
      return false;
  }
}
export function evalCondition(c: Condition | undefined, ctx: Ctx): boolean {
  if (!c) return true;
  if ("all" in c) return c.all.every((x) => evalCondition(x, ctx));
  if ("any" in c) return c.any.some((x) => evalCondition(x, ctx));
  if ("not" in c) return !evalCondition(c.not, ctx);
  return evalLeaf(c, ctx);
}

// ---- scoring --------------------------------------------------------------------------------------------------------------------
const optionsOf = (q: Question): Option[] =>
  q.options && q.options.length
    ? q.options
    : q.type === "yes_no"
      ? [
          { id: "yes", label: "Yes" },
          { id: "no", label: "No" },
        ]
      : [];
const pickedIds = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.map(String)
    : v === undefined || v === null || v === ""
      ? []
      : [typeof v === "boolean" ? (v ? "yes" : "no") : String(v)];

/** Largest number a number question accepts when the form sets no limit, and the largest score one question can add. */
export const NUMBER_LIMIT = 1e9;
export const QUESTION_SCORE_CAP = 1e8;
/** A whole score must fit numeric(12,2). */
export const SCORE_COLUMN_MAX = 9_999_999_999;
export const clampScore = (n: number): number =>
  Number.isFinite(n) ? Math.min(Math.max(n, -SCORE_COLUMN_MAX), SCORE_COLUMN_MAX) : 0;
const clampNumber = (n: number, q: Question): number =>
  Math.min(Math.max(n, q.min ?? -NUMBER_LIMIT), q.max ?? NUMBER_LIMIT);

/** Points one answer earns: option scores, quiz points for correct answers, weight times a number. */
export function questionScore(q: Question, v: unknown): number {
  if (isEmpty(v)) return 0;
  let s = 0;
  const opts = optionsOf(q);
  if (opts.length) {
    const picked = pickedIds(q.type === "ranking" ? [] : v);
    for (const o of opts) if (picked.includes(o.id)) s += o.score ?? 0;
    if (q.points && opts.some((o) => o.correct)) {
      const correct = opts.filter((o) => o.correct).map((o) => o.id);
      const exact = correct.length === picked.length && correct.every((c) => picked.includes(c));
      if (exact) s += q.points;
    }
  }
  if (q.weight) {
    const n = num(v);
    if (n !== null) s += clampNumber(n, q) * q.weight;
  }
  // one question never adds more than its stated maximum, whatever was sent
  return Math.min(Math.max(s, -QUESTION_SCORE_CAP), Math.min(questionMax(q), QUESTION_SCORE_CAP));
}
/** Highest score a question can add, for percentages. */
export function questionMax(q: Question): number {
  let s = 0;
  const opts = optionsOf(q);
  if (opts.length) {
    const multi = (q.maxChoices ?? 1) > 1;
    const scores = opts
      .map((o) => o.score ?? 0)
      .filter((x) => x > 0)
      .sort((a, b) => b - a);
    s += multi ? scores.slice(0, q.maxChoices).reduce((a, b) => a + b, 0) : (scores[0] ?? 0);
    if (q.points && opts.some((o) => o.correct)) s += q.points;
  }
  if (q.weight) {
    const top =
      q.type === "nps"
        ? 10
        : q.type === "rating" || q.type === "opinion_scale"
          ? (q.steps ?? 5)
          : (q.max ?? 0);
    s += Math.max(0, Math.min(top * q.weight, QUESTION_SCORE_CAP));
  }
  return s;
}

// ---- visibility and requirement -------------------------------------------------------------------------------------------------
export const isVisible = (q: Question, ctx: Ctx) => evalCondition(q.showIf, ctx);
export const isRequired = (q: Question, ctx: Ctx) =>
  !DISPLAY_ONLY.includes(q.type) &&
  (q.required || (q.requiredIf ? evalCondition(q.requiredIf, ctx) : false));

/** Has the person given what this question needs? Groups need every visible required child. */
export function isAnswered(q: Question, ctx: Ctx): boolean {
  if (q.type === "group") {
    return (q.children ?? []).every(
      (c) => !isVisible(c, ctx) || !isRequired(c, ctx) || isAnswered(c, ctx),
    );
  }
  if (DISPLAY_ONLY.includes(q.type)) return true;
  const v = ctx.answers[q.id];
  if (q.type === "legal") return v === true;
  if (q.type === "yes_no") return v === true || v === false || v === "yes" || v === "no";
  if (q.type === "matrix") {
    const rows = q.rows ?? [];
    const o = (v ?? {}) as Record<string, unknown>;
    return rows.length > 0 && rows.every((r) => !isEmpty(o[r.id]));
  }
  if (q.type === "contact") {
    const o = (v ?? {}) as Record<string, unknown>;
    return (q.parts ?? ["first_name", "last_name", "email", "phone"]).every(
      (p) => p === "company" || !isEmpty(o[p]),
    );
  }
  if (q.type === "address") {
    const o = (v ?? {}) as Record<string, unknown>;
    return !isEmpty(o.line1) && !isEmpty(o.city) && !isEmpty(o.postal);
  }
  return !isEmpty(v);
}

// ---- the walk -------------------------------------------------------------------------------------------------------------------
export interface Walk {
  /** top level question ids shown to this person, in order */
  path: string[];
  /** all ids with an answer that counts (path questions and their visible children) */
  counted: string[];
  ending: Ending | null;
  /** first required question not answered yet (when complete is false) */
  stoppedAt: string | null;
  /** every required question still empty (all of them with `lenient`, otherwise only the first) */
  missing: string[];
  complete: boolean;
  ctx: Ctx;
  score: number;
  maxScore: number;
  knockedOut: string[];
}

function scoreSoFar(def: FormDefinition, ctx: Ctx, counted: string[]): number {
  let s = 0;
  for (const id of counted) {
    const q = findQuestion(def, id);
    if (q) s += questionScore(q, ctx.answers[id]);
  }
  return s;
}

function runCalc(def: FormDefinition, afterId: string, ctx: Ctx) {
  for (const step of def.calc) {
    if (step.after !== afterId) continue;
    if (!evalCondition(step.when, ctx)) continue;
    const base =
      ctx.vars[step.variable] ?? def.variables.find((v) => v.id === step.variable)?.initial ?? 0;
    const val =
      typeof step.value === "number" ? step.value : (num(refValue(step.value.ref, ctx)) ?? 0);
    const next =
      step.op === "set"
        ? val
        : step.op === "add"
          ? base + val
          : step.op === "subtract"
            ? base - val
            : base * val;
    ctx.vars[step.variable] = Number.isFinite(next) ? next : base;
  }
}

/** Does this answer fail the question's knock-out rule? A missing answer on a visible question also fails. It only flags; nobody is rejected. */
export function failsKnockout(q: Question, v: unknown): boolean {
  const k = q.knockout;
  if (!k) return false;
  if (isEmpty(v)) return true;
  const a = atoms(v);
  switch (k.op) {
    case "not_empty":
      return false;
    case "equals":
      return !a.includes(norm(k.value));
    case "in":
      return !a.some((x) => (Array.isArray(k.value) ? k.value : [k.value]).map(norm).includes(x));
    case "contains":
      return !a.some((x) => x.includes(norm(k.value)));
    case "gte":
      return !(
        num(v) !== null &&
        num(k.value) !== null &&
        (num(v) as number) >= (num(k.value) as number)
      );
    case "lte":
      return !(
        num(v) !== null &&
        num(k.value) !== null &&
        (num(v) as number) <= (num(k.value) as number)
      );
    case "between": {
      const [lo, hi] = Array.isArray(k.value) ? [num(k.value[0]), num(k.value[1])] : [null, null];
      const n = num(v);
      return !(n !== null && lo !== null && hi !== null && n >= lo && n <= hi);
    }
    default:
      return false;
  }
}

export function pickEnding(def: FormDefinition, ctx: Ctx): Ending {
  for (const e of def.endings) if (e.when && evalCondition(e.when, ctx)) return e;
  return def.endings.find((e) => !e.when) ?? def.endings[def.endings.length - 1];
}

/** Walks the form from the top with the given answers. Deterministic and always terminates. */
export function walk(
  def: FormDefinition,
  answers: Answers,
  hidden: Record<string, string> = {},
  opts: { lenient?: boolean } = {},
): Walk {
  const ctx: Ctx = emptyCtx(hidden);
  ctx.answers = answers;
  for (const v of def.variables) ctx.vars[v.id] = v.initial;
  const top = def.questions;
  const path: string[] = [];
  const counted: string[] = [];
  const knockedOut: string[] = [];
  let ending: Ending | null = null;
  let stoppedAt: string | null = null;
  const missing: string[] = [];
  let i = 0;
  let guard = 0;
  while (i < top.length && guard++ < 1000) {
    const q = top[i];
    ctx.score = scoreSoFar(def, ctx, counted);
    if (!isVisible(q, ctx)) {
      i++;
      continue;
    }
    path.push(q.id);
    const kids = q.type === "group" ? (q.children ?? []).filter((c) => isVisible(c, ctx)) : [];
    if (q.type !== "group") counted.push(q.id);
    for (const c of kids) counted.push(c.id);
    const done = isAnswered(q, ctx);
    const blocks = q.type === "group" ? !done : !done && isRequired(q, ctx);
    if (blocks) {
      const at =
        q.type === "group"
          ? (kids.find((c) => isRequired(c, ctx) && !isAnswered(c, ctx))?.id ?? q.id)
          : q.id;
      stoppedAt ??= at;
      missing.push(at);
      if (!opts.lenient) break;
      i++;
      continue;
    }
    for (const c of [q, ...kids]) {
      if (c.type !== "group" && failsKnockout(c, ctx.answers[c.id]) && !knockedOut.includes(c.id)) {
        knockedOut.push(c.id);
        ctx.knockouts = knockedOut.length;
      }
    }
    runCalc(def, q.id, ctx);
    for (const c of kids) runCalc(def, c.id, ctx);
    ctx.score = scoreSoFar(def, ctx, counted);
    let next = i + 1;
    for (const j of q.jumps ?? []) {
      if (!evalCondition(j.when, ctx)) continue;
      if (j.to.startsWith("end:")) {
        ending = def.endings.find((e) => e.id === j.to.slice(4)) ?? null;
        next = top.length;
      } else {
        const at = top.findIndex((x) => x.id === j.to);
        if (at > i) next = at;
      }
      break;
    }
    i = next;
  }
  ctx.score = scoreSoFar(def, ctx, counted);
  const complete = missing.length === 0;
  if (complete && !ending) ending = pickEnding(def, ctx);
  let maxScore = 0;
  for (const id of counted) {
    const q = findQuestion(def, id);
    if (q) maxScore += questionMax(q);
  }
  return {
    path,
    counted,
    ending,
    stoppedAt,
    missing,
    complete,
    ctx,
    score: ctx.score,
    maxScore,
    knockedOut,
  };
}

/** The question to show after `currentId` for the answers so far (the client uses this; the server uses walk). */
export function nextStep(
  def: FormDefinition,
  answers: Answers,
  hidden: Record<string, string>,
  currentId: string,
): { kind: "question"; id: string } | { kind: "ending"; ending: Ending } | { kind: "stay" } {
  const w = walk(def, answers, hidden);
  const at = w.path.indexOf(currentId);
  if (at < 0) return { kind: "stay" };
  if (w.stoppedAt && w.path[w.path.length - 1] === currentId) return { kind: "stay" };
  const nxt = w.path[at + 1];
  if (nxt) return { kind: "question", id: nxt };
  return w.complete && w.ending ? { kind: "ending", ending: w.ending } : { kind: "stay" };
}

// ---- recall ---------------------------------------------------------------------------------------------------------------------
const RECALL = /\{\{\s*([a-z][a-z0-9_.]{0,40})\s*(?:\|\s*([^}]{0,40}))?\}\}/gi;
export function recallValue(def: FormDefinition, ctx: Ctx, ref: string): string {
  let v: unknown;
  if (ref === "name") {
    const q = allQuestions(def).find((x) => x.mapsTo === "full_name" || x.type === "contact");
    const a = q ? ctx.answers[q.id] : undefined;
    if (q?.type === "contact" && a && typeof a === "object") {
      const o = a as Record<string, unknown>;
      v = cleanText(o.first_name, 60) || cleanText(o.name, 60);
    } else v = a;
    if (typeof v === "string") v = v.trim().split(/\s+/)[0];
  } else if (ref === "score") v = Math.round(ctx.score * 100) / 100;
  else v = refValue(ref, ctx);
  if (isEmpty(v)) return "";
  const q = findQuestion(def, ref);
  if (q && optionsOf(q).length) {
    const labels = pickedIds(v).map(
      (id) => optionsOf(q).find((o) => o.id === id)?.label ?? id.replace(/^other:/, ""),
    );
    return labels.join(", ").slice(0, 200);
  }
  if (Array.isArray(v))
    return v
      .map((x) => (typeof x === "object" ? "" : String(x)))
      .filter(Boolean)
      .join(", ")
      .slice(0, 200);
  if (typeof v === "object") return "";
  return typeof v === "boolean" ? (v ? "Yes" : "No") : String(v).slice(0, 200);
}
/** Replaces {{name}}, {{q_id}}, {{hidden.source}}, {{var.x}}, {{score}} (and {{name|there}} fallbacks). Output is plain text only. */
export function recall(text: string, def: FormDefinition, ctx: Ctx): string {
  if (!text || !text.includes("{{")) return text;
  return text.replace(RECALL, (_m, ref: string, fallback?: string) => {
    const out = recallValue(def, ctx, ref.toLowerCase());
    return out || (fallback ?? "").trim();
  });
}
/** Recall references used by a text. */
export const recallRefs = (text: string): string[] =>
  [...(text ?? "").matchAll(RECALL)].map((m) => m[1].toLowerCase());

// ---- answer validation ----------------------------------------------------------------------------------------------------------
export type Normalised = { ok: true; value: unknown } | { ok: false; error: string };
const fail = (error: string): Normalised => ({ ok: false, error });
const EMAIL =
  /^[^\s@<>()[\]\\,;:"]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
export const PHONE = /^\+[1-9]\d{7,14}$/;

export function normaliseUrl(raw: string): string | null {
  const s = cleanText(raw, 500);
  if (!s) return null;
  const withProto = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`;
  try {
    const u = new URL(withProto);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (!u.hostname.includes(".")) return null;
    return u.toString().slice(0, 500);
  } catch {
    return null;
  }
}

const isoDate = (s: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) &&
  new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);

/** Cleans and checks one answer. An empty answer is fine here (requiredness is checked by the walk). */
export function normaliseAnswer(q: Question, raw: unknown): Normalised {
  if (raw === undefined || raw === null || raw === "" || (Array.isArray(raw) && raw.length === 0))
    return { ok: true, value: undefined };
  const opts = optionsOf(q);
  switch (q.type) {
    case "statement":
    case "group":
      return { ok: true, value: undefined };
    case "short_text":
    case "long_text": {
      const max = Math.min(q.maxLength ?? (q.type === "short_text" ? 500 : 5000), 20_000);
      const s = cleanText(raw, max + 1);
      if (!s) return { ok: true, value: undefined };
      if (s.length > max) return fail(`Use at most ${max} characters.`);
      return { ok: true, value: s };
    }
    case "email": {
      const s = cleanText(raw, 200).toLowerCase();
      return EMAIL.test(s)
        ? { ok: true, value: s }
        : fail("Enter a valid email address, for example name@example.com.");
    }
    case "phone": {
      const s = cleanText(raw, 30).replace(/[\s().-]/g, "");
      return PHONE.test(s)
        ? { ok: true, value: s }
        : fail("Enter a phone number with the country code, for example +91 98765 43210.");
    }
    case "number": {
      const n = num(raw);
      if (n === null) return fail("Enter a number.");
      if (Math.abs(n) > NUMBER_LIMIT) return fail("Enter a smaller number.");
      if (q.min !== undefined && n < q.min) return fail(`Enter a number of ${q.min} or more.`);
      if (q.max !== undefined && n > q.max) return fail(`Enter a number of ${q.max} or less.`);
      return { ok: true, value: n };
    }
    case "website": {
      const u = normaliseUrl(String(raw));
      return u ? { ok: true, value: u } : fail("Enter a web address, for example example.com.");
    }
    case "linkedin_import": {
      const u = normaliseUrl(
        typeof raw === "object" ? String((raw as { url?: unknown }).url ?? "") : String(raw),
      );
      if (!u || !/^https?:\/\/([a-z0-9-]+\.)*linkedin\.com\//i.test(u))
        return fail("Paste the link to your LinkedIn profile.");
      return { ok: true, value: { url: u } };
    }
    case "date": {
      const s = cleanText(raw, 10);
      if (!isoDate(s)) return fail("Enter a valid date.");
      return { ok: true, value: s };
    }
    case "multiple_choice":
    case "picture_choice":
    case "dropdown": {
      const list = (Array.isArray(raw) ? raw : [raw]).map((x) => cleanText(x, 220));
      const max = q.type === "dropdown" ? 1 : (q.maxChoices ?? 1);
      if (list.length > max)
        return fail(max === 1 ? "Choose one option." : `Choose up to ${max} options.`);
      const out: string[] = [];
      for (const id of list) {
        if (opts.some((o) => o.id === id)) out.push(id);
        else if (q.allowOther && id.startsWith("other:") && id.length > 6)
          out.push(id.slice(0, 206));
        else return fail("Choose one of the options.");
      }
      if (new Set(out).size !== out.length) return fail("Each option can be picked once.");
      return { ok: true, value: max === 1 && !Array.isArray(raw) ? out[0] : out };
    }
    case "yes_no": {
      const s = norm(raw);
      if (s === "yes" || s === "true") return { ok: true, value: true };
      if (s === "no" || s === "false") return { ok: true, value: false };
      return fail("Choose Yes or No.");
    }
    case "legal":
      return raw === true || raw === "true"
        ? { ok: true, value: true }
        : { ok: true, value: false };
    case "opinion_scale":
    case "rating":
    case "nps": {
      const n = num(raw);
      if (n === null || !Number.isInteger(n)) return fail("Choose a value.");
      const steps = q.type === "nps" ? 11 : (q.steps ?? 5);
      const lo = q.type === "nps" ? 0 : q.type === "rating" || q.startAtOne !== false ? 1 : 0;
      const hi =
        q.type === "nps" ? 10 : q.type === "rating" || q.startAtOne !== false ? steps : steps - 1;
      if (n < lo || n > hi) return fail(`Choose a value from ${lo} to ${hi}.`);
      return { ok: true, value: n };
    }
    case "ranking": {
      if (!Array.isArray(raw)) return fail("Put the options in order.");
      const ids = raw.map((x) => cleanText(x, 60));
      const ok =
        ids.length === opts.length &&
        new Set(ids).size === ids.length &&
        ids.every((i) => opts.some((o) => o.id === i));
      return ok ? { ok: true, value: ids } : fail("Put every option in order.");
    }
    case "matrix": {
      if (typeof raw !== "object" || Array.isArray(raw)) return fail("Answer each row.");
      const out: Record<string, string | string[]> = {};
      for (const r of q.rows ?? []) {
        const v = (raw as Record<string, unknown>)[r.id];
        if (v === undefined || v === null || v === "") continue;
        const cols = (Array.isArray(v) ? v : [v]).map((x) => cleanText(x, 60));
        if (!cols.every((c) => (q.columns ?? []).some((k) => k.id === c)))
          return fail("Choose one of the columns.");
        if (!q.multiple && cols.length > 1) return fail("Choose one column per row.");
        out[r.id] = q.multiple ? cols : cols[0];
      }
      return Object.keys(out).length ? { ok: true, value: out } : { ok: true, value: undefined };
    }
    case "file_upload":
    case "video_answer":
    case "audio_answer": {
      const arr = Array.isArray(raw) ? raw : [raw];
      const max = q.maxFiles ?? 1;
      if (arr.length > max) return fail(`Add at most ${max} file${max > 1 ? "s" : ""}.`);
      const out = [];
      for (const f of arr) {
        const o = f as Record<string, unknown>;
        if (!o || typeof o.id !== "string" || !/^[0-9a-f-]{36}$/.test(o.id))
          return fail("That file could not be used. Add it again.");
        out.push({
          id: o.id,
          name: cleanText(o.name, 120) || "file",
          size: Number(o.size) || 0,
          mime: cleanText(o.mime, 60),
        });
      }
      return { ok: true, value: out };
    }
    case "signature": {
      const o = raw as Record<string, unknown>;
      if (
        !o ||
        typeof o !== "object" ||
        typeof o.fileId !== "string" ||
        !/^[0-9a-f-]{36}$/.test(o.fileId)
      )
        return fail("Please sign in the box.");
      return { ok: true, value: { fileId: o.fileId, typed: cleanText(o.typed, 120) || undefined } };
    }
    case "contact": {
      const o = (raw ?? {}) as Record<string, unknown>;
      const out: Record<string, string> = {};
      for (const p of q.parts ?? ["first_name", "last_name", "email", "phone"]) {
        const v = o[p];
        if (v === undefined || v === null || v === "") continue;
        if (p === "email") {
          const e = cleanText(v, 200).toLowerCase();
          if (!EMAIL.test(e)) return fail("Enter a valid email address.");
          out[p] = e;
        } else if (p === "phone") {
          const ph = cleanText(v, 30).replace(/[\s().-]/g, "");
          if (!PHONE.test(ph))
            return fail("Enter a phone number with the country code, for example +91 98765 43210.");
          out[p] = ph;
        } else out[p] = cleanText(v, 120);
      }
      return Object.keys(out).length ? { ok: true, value: out } : { ok: true, value: undefined };
    }
    case "address": {
      const o = (raw ?? {}) as Record<string, unknown>;
      const out: Record<string, string> = {};
      for (const k of ["line1", "line2", "city", "state", "postal", "country"]) {
        const s = cleanText(o[k], 160);
        if (s) out[k] = s;
      }
      return Object.keys(out).length ? { ok: true, value: out } : { ok: true, value: undefined };
    }
    case "booking": {
      const s = cleanText(
        typeof raw === "object" ? (raw as { startsAt?: unknown }).startsAt : raw,
        40,
      );
      return Number.isNaN(Date.parse(s))
        ? fail("Pick one of the times shown.")
        : { ok: true, value: { startsAt: new Date(s).toISOString() } };
    }
    default:
      return fail("This answer cannot be used.");
  }
}

export interface AnswerProblem {
  id: string;
  error: string;
}
/**
 * Cleans a whole answer map for a definition: unknown ids and answers to hidden questions are dropped, values normalised.
 * `strict` (submit) also reports required questions that are still empty.
 */
export function sanitiseAnswers(
  def: FormDefinition,
  raw: unknown,
  hidden: Record<string, string> = {},
  strict = false,
): { answers: Answers; problems: AnswerProblem[]; walk: Walk } {
  const problems: AnswerProblem[] = [];
  const input = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<
    string,
    unknown
  >;
  const clean: Answers = {};
  const byId = new Map(allQuestions(def).map((q) => [q.id, q]));
  for (const [id, v] of Object.entries(input)) {
    const q = byId.get(id);
    if (!q) continue;
    const r = normaliseAnswer(q, v);
    if (!r.ok) problems.push({ id, error: r.error });
    else if (r.value !== undefined) clean[id] = r.value;
  }
  // answers to questions this person never saw (hidden by logic or skipped by a jump) are dropped. A rule may look at a dropped answer,
  // so repeat until nothing changes (answers are only ever removed, so this ends).
  let w = walk(def, clean, hidden);
  for (let round = 0; round < 50; round++) {
    const keep = new Set(w.counted);
    let changed = false;
    for (const id of Object.keys(clean)) {
      const q = byId.get(id);
      const drop = strict ? !keep.has(id) : !!q && !isVisible(q, w.ctx);
      if (drop) {
        delete clean[id];
        changed = true;
      }
    }
    if (!changed) break;
    w = walk(def, clean, hidden);
  }
  if (strict && w.stoppedAt) {
    const q = byId.get(w.stoppedAt);
    if (q && !problems.some((p) => p.id === w.stoppedAt))
      problems.push({
        id: w.stoppedAt,
        error:
          q.type === "legal"
            ? "Please tick this box to continue."
            : "This question needs an answer.",
      });
  }
  return { answers: clean, problems, walk: w };
}

// ---- definition checks ----------------------------------------------------------------------------------------------------------
export interface Issue {
  level: "error" | "warning";
  path: string;
  message: string;
}

const conditionRefs = (c: Condition | undefined): string[] =>
  !c
    ? []
    : "all" in c
      ? c.all.flatMap(conditionRefs)
      : "any" in c
        ? c.any.flatMap(conditionRefs)
        : "not" in c
          ? conditionRefs(c.not)
          : [c.ref];

export function validateDefinition(
  def: FormDefinition,
  opts: { wiring?: "application" | "candidate" | "none"; linkedinEnabled?: boolean } = {},
): Issue[] {
  const issues: Issue[] = [];
  const err = (path: string, message: string) => issues.push({ level: "error", path, message });
  const warn = (path: string, message: string) => issues.push({ level: "warning", path, message });
  const all = allQuestions(def);
  const ids = new Set<string>();
  for (const q of all) {
    if (ids.has(q.id)) err(`questions.${q.id}`, `The id "${q.id}" is used twice.`);
    ids.add(q.id);
  }
  const endIds = new Set<string>();
  for (const e of def.endings) {
    if (endIds.has(e.id) || ids.has(e.id))
      err(`endings.${e.id}`, `The id "${e.id}" is used twice.`);
    endIds.add(e.id);
  }
  if (!def.endings.some((e) => !e.when))
    warn("endings", "Add a default ending with no condition so everyone sees one.");
  const known = (ref: string) =>
    ref === "score" ||
    ref === "knockouts" ||
    ids.has(ref) ||
    ref.startsWith("hidden.") ||
    (ref.startsWith("var.") && def.variables.some((v) => v.id === ref.slice(4)));
  const topIndex = new Map(def.questions.map((q, i) => [q.id, i]));
  def.questions.forEach((q, i) => {
    if (!q.title.trim() && q.type !== "group")
      err(`questions.${q.id}.title`, "Write the question.");
    for (const c of [q.showIf, q.requiredIf, ...(q.jumps ?? []).map((j) => j.when)])
      for (const r of conditionRefs(c))
        if (!known(r)) err(`questions.${q.id}`, `A rule uses "${r}", which does not exist.`);
    for (const j of q.jumps ?? []) {
      if (j.to.startsWith("end:")) {
        if (!endIds.has(j.to.slice(4)))
          err(`questions.${q.id}.jumps`, `The ending "${j.to.slice(4)}" does not exist.`);
      } else {
        const at = topIndex.get(j.to);
        if (at === undefined)
          err(`questions.${q.id}.jumps`, `The question "${j.to}" does not exist.`);
        else if (at <= i)
          err(`questions.${q.id}.jumps`, "A jump can only go forward or to an ending.");
      }
    }
    for (const kid of q.children ?? [])
      if (kid.type === "group") err(`questions.${kid.id}`, "Groups cannot be nested.");
    if (q.type === "group" && !(q.children ?? []).length)
      err(`questions.${q.id}`, "A group needs at least one question.");
    if (
      ["multiple_choice", "picture_choice", "dropdown", "ranking"].includes(q.type) &&
      (q.options ?? []).length < 2
    )
      err(`questions.${q.id}.options`, "Add at least two options.");
    if (q.type === "picture_choice" && (q.options ?? []).some((o) => !o.image))
      warn(`questions.${q.id}.options`, "Every picture choice option needs a picture.");
    if (q.type === "matrix" && (!(q.rows ?? []).length || !(q.columns ?? []).length))
      err(`questions.${q.id}`, "A matrix needs rows and columns.");
    if (q.type === "booking" && !(q.booking?.interviewerIds ?? []).length)
      err(`questions.${q.id}`, "Choose who takes the interview.");
    if (q.type === "linkedin_import" && !opts.linkedinEnabled)
      err(`questions.${q.id}`, "LinkedIn import is switched off on this server.");
    if (q.weight) {
      if (!["number", "rating", "nps", "opinion_scale"].includes(q.type))
        err(
          `questions.${q.id}.weight`,
          "A weight only works on a number, rating or scale question.",
        );
      else if (q.type === "number" && (q.max === undefined || !Number.isFinite(q.max)))
        err(
          `questions.${q.id}.weight`,
          "A weighted number question needs a highest allowed number, so the score stays bounded.",
        );
      else if (Math.abs((q.type === "number" ? (q.max ?? 0) : 10) * q.weight) > QUESTION_SCORE_CAP)
        err(`questions.${q.id}.weight`, "The weight is too large for this question.");
    }
    if (q.type === "legal" && !q.consent?.text)
      warn(`questions.${q.id}`, "Say what the tick means.");
    const opt = new Set<string>();
    for (const o of q.options ?? []) {
      if (opt.has(o.id)) err(`questions.${q.id}.options`, `The option id "${o.id}" is used twice.`);
      opt.add(o.id);
    }
  });
  for (const e of def.endings) {
    for (const r of conditionRefs(e.when))
      if (!known(r)) err(`endings.${e.id}`, `A rule uses "${r}", which does not exist.`);
    if (
      e.kind === "knockout" &&
      /reject|unfortunately|not (a )?(fit|suitable)|failed|disqualif/i.test(
        `${e.title} ${e.message}`,
      )
    )
      warn(
        `endings.${e.id}`,
        "Knock-outs only flag the answer for a person. Do not tell the candidate they failed.",
      );
  }
  for (const c of def.calc) {
    if (c.after && !ids.has(c.after))
      err("calc", `A calculator step points at "${c.after}", which does not exist.`);
    for (const r of conditionRefs(c.when))
      if (!known(r)) err("calc", `A rule uses "${r}", which does not exist.`);
  }
  const texts = [
    def.welcome.title,
    def.welcome.message,
    ...all.flatMap((q) => [q.title, q.description ?? ""]),
    ...def.endings.flatMap((e) => [e.title, e.message]),
  ];
  for (const t of texts)
    for (const r of recallRefs(t)) {
      const base =
        r === "name" ||
        r === "score" ||
        r.startsWith("hidden.") ||
        r.startsWith("var.") ||
        ids.has(r);
      if (!base) err("recall", `{{${r}}} does not match a question.`);
    }
  if (opts.wiring && opts.wiring !== "none") {
    if (!all.some((q) => q.type === "legal" && q.consent?.purpose === "processing"))
      err(
        "consent",
        "A form that creates a candidate needs a consent question for processing their data.",
      );
    const hasEmail = all.some(
      (q) =>
        q.type === "email" || (q.type === "contact" && (q.parts ?? ["email"]).includes("email")),
    );
    const hasPhone = all.some(
      (q) => q.type === "phone" || (q.type === "contact" && (q.parts ?? []).includes("phone")),
    );
    if (!hasEmail && !hasPhone)
      err("contact", "Ask for an email or a phone number so we can reach the person.");
  }
  for (const lang of def.languages)
    if (lang !== def.defaultLanguage && !def.translations[lang])
      warn("languages", `No translations yet for "${lang}".`);
  if (def.languages.length && !def.languages.includes(def.defaultLanguage))
    err("languages", "The default language must be in the list.");
  return issues;
}
export const hasErrors = (i: Issue[]) => i.some((x) => x.level === "error");

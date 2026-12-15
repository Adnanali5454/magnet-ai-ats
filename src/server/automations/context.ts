/**
 * The data mapper: `{{candidate.first_name}}` style values, conditions, and the redaction applied to everything stored in run logs.
 * Contact data (email, phone) is never part of the context: the send step looks it up itself, so a template cannot leak it into a log.
 */
import type { Cond } from "./graph";

export type Ctx = Record<string, unknown>;

export function getPath(ctx: unknown, path: string): unknown {
  let v: unknown = ctx;
  for (const part of path.trim().split(".")) {
    if (v == null) return undefined;
    if (Array.isArray(v) && /^\d+$/.test(part)) v = v[Number(part)];
    else if (typeof v === "object") v = (v as Record<string, unknown>)[part];
    else return undefined;
  }
  return v;
}

const TOKEN = /\{\{\s*([a-zA-Z0-9_.\-]+)\s*\}\}/g;

export function renderString(s: string, ctx: Ctx, missing?: string[]): string {
  return s.replace(TOKEN, (_m, p: string) => {
    const v = getPath(ctx, p);
    if (v === undefined || v === null) {
      missing?.push(p);
      return "";
    }
    return typeof v === "object" ? JSON.stringify(v) : String(v);
  });
}

/** A string that is exactly one token keeps the value's type (a number stays a number). */
export function resolveValue(v: unknown, ctx: Ctx, missing?: string[]): unknown {
  if (typeof v === "string") {
    const m = /^\{\{\s*([a-zA-Z0-9_.\-]+)\s*\}\}$/.exec(v);
    if (m) {
      const x = getPath(ctx, m[1]);
      if (x === undefined) missing?.push(m[1]);
      return x ?? null;
    }
    return renderString(v, ctx, missing);
  }
  if (Array.isArray(v)) return v.map((x) => resolveValue(x, ctx, missing));
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).map(([k, x]) => [
        k,
        resolveValue(x, ctx, missing),
      ]),
    );
  return v;
}

const num = (v: unknown) =>
  typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
export function evalCond(c: Cond, ctx: Ctx): boolean {
  const v = getPath(ctx, c.path);
  const want = typeof c.value === "string" ? renderString(c.value, ctx) : c.value;
  switch (c.op) {
    case "exists":
      return v !== undefined && v !== null && v !== "";
    case "not_exists":
      return v === undefined || v === null || v === "";
    case "eq":
      return String(v ?? "").toLowerCase() === String(want ?? "").toLowerCase();
    case "neq":
      return String(v ?? "").toLowerCase() !== String(want ?? "").toLowerCase();
    case "gt":
      return num(v) > num(want);
    case "gte":
      return num(v) >= num(want);
    case "lt":
      return num(v) < num(want);
    case "lte":
      return num(v) <= num(want);
    case "contains":
      return Array.isArray(v)
        ? v.map((x) => String(x).toLowerCase()).includes(String(want).toLowerCase())
        : String(v ?? "")
            .toLowerCase()
            .includes(String(want ?? "").toLowerCase());
    case "starts_with":
      return String(v ?? "")
        .toLowerCase()
        .startsWith(String(want ?? "").toLowerCase());
    case "in": {
      const list = Array.isArray(want)
        ? want
        : String(want ?? "")
            .split(",")
            .map((x) => x.trim());
      return list.map((x) => String(x).toLowerCase()).includes(String(v ?? "").toLowerCase());
    }
  }
}
export function evalConditions(conds: Cond[], match: "all" | "any", ctx: Ctx): boolean {
  return match === "any"
    ? conds.some((c) => evalCond(c, ctx))
    : conds.every((c) => evalCond(c, ctx));
}

const SENSITIVE =
  /(^|_)(email|phone|mobile|resume_url|salary|ctc|address|date_of_birth|dob|notes?|token|secret|password|authorization|api_key|signature)(_|$)/i;
/** Run logs keep what a person needs to understand a step, never contact details, pay or secrets. */
export function redact(v: unknown, depth = 0): unknown {
  if (depth > 6) return "[deep]";
  if (typeof v === "string") return v.length > 2000 ? `${v.slice(0, 2000)}...` : v;
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => redact(x, depth + 1));
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).map(([k, x]) => [
        k,
        SENSITIVE.test(k) ? "[hidden]" : redact(x, depth + 1),
      ]),
    );
  return v;
}

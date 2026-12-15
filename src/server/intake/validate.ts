import type { z } from "zod";
import { E } from "../ats/ctx";

/** zod parse that becomes a plain 400 with the first problem in words. */
export function parseOrInvalid<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  const r = schema.safeParse(raw);
  if (r.success) return r.data;
  const i = r.error.issues[0];
  throw E.invalid(`${i.path.join(".") || "input"}: ${i.message}`, r.error.issues.slice(0, 5));
}

/** Validate input the way the services want it: a bad value becomes a plain 400 (with the first problem in words), never a stack trace. */
import type { z } from "zod";
import { E } from "../ats/ctx";

export function parseIn<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  const i = r.error.issues[0];
  const where = i?.path?.length ? `${i.path.join(".")}: ` : "";
  throw E.invalid(`${where}${i?.message ?? "Please check the values"}`, r.error.issues);
}

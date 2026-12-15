/* eslint-disable @typescript-eslint/no-explicit-any */
import { z } from "zod";
import type { ConnectorContext, TestResult } from "../types";

/** Turn an HTTP response from a provider into a plain-language test result. */
export async function judge(
  res: Response,
  okMessage: string,
  account?: (body: any) => string | undefined,
): Promise<TestResult> {
  if (res.status === 401 || res.status === 403)
    return {
      ok: false,
      message: `The provider refused the credentials (HTTP ${res.status}). Check the key or reconnect.`,
    };
  if (res.status === 429)
    return {
      ok: false,
      message: "The provider says too many requests (HTTP 429). Try again soon.",
    };
  if (res.status >= 400) return { ok: false, message: `The provider answered HTTP ${res.status}.` };
  let body: any = null;
  try {
    body = await res.clone().json();
  } catch {
    /* not json */
  }
  return { ok: true, message: okMessage, account: account?.(body) };
}

export const str = (label?: string) =>
  z
    .string()
    .trim()
    .max(500)
    .optional()
    .describe(label ?? "");
export const urlOpt = z.string().trim().url().max(500).optional();

export function cfg<T = string>(ctx: ConnectorContext, key: string): T | undefined {
  const v = ctx.config[key];
  return v === "" || v == null ? undefined : (v as T);
}

/** Planned connectors: actions are stubs until their phase. */
export function plannedAction(name: string, label: string, phase: string) {
  return {
    name,
    label,
    write: false as const,
    description: `Arrives in ${phase}.`,
    input: z.object({}).passthrough(),
    async run() {
      return { ok: false, message: `${label} is not built yet (${phase}).` };
    },
  };
}

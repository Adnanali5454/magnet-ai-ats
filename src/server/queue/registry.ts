/**
 * Typed job definitions. A job has a name, a zod payload schema, retry and expiry settings, an optional singleton key and an optional
 * schedule. Define one with `defineJob`, register it with `registerJob` and list it in jobs/index.ts so both the web process
 * (validates and enqueues) and the worker (runs it) know it.
 */
import type { z } from "zod";

export interface JobContext {
  jobId: string;
  attempt: number;
  signal: AbortSignal;
  /** Structured log line tied to this job. Never log secrets or candidate text. */
  log: (message: string, extra?: Record<string, unknown>) => void;
}

export interface JobDefinition<S extends z.ZodType = z.ZodType> {
  /** Lower case, dots or dashes allowed, for example "system.health-sweep". Also the queue name. */
  name: string;
  /** Short title for Settings > Jobs. */
  label: string;
  /** One plain sentence: what this job does. */
  description: string;
  payload: S;
  handler: (payload: z.output<S>, ctx: JobContext) => Promise<unknown>;
  /** Retries after the first attempt. Default 3. */
  retryLimit?: number;
  /** Seconds before the first retry. Default 30. */
  retryDelaySeconds?: number;
  /** Exponential backoff between retries. Default true. */
  retryBackoff?: boolean;
  /** Seconds a run may take before it counts as failed. Default 900. */
  expireInSeconds?: number;
  /** Collapse duplicates: only one waiting job per singleton key (callers pass `singletonKey` to enqueue). Implied by `singletonKey` and `schedule`. */
  singleton?: boolean;
  /** Derive a singleton key from the payload so duplicates collapse into one waiting job. */
  singletonKey?: (payload: z.output<S>) => string | undefined;
  /** 5 field cron in `tz` (default Asia/Kolkata). Scheduled jobs also take a per job lock so two workers never run them at once. */
  schedule?: { cron: string; tz?: string };
  /** Parallel runs inside one worker. Default 1 for scheduled jobs, 4 otherwise. */
  concurrency?: number;
}

export const JOB_NAME = /^[a-z0-9][a-z0-9._-]{0,60}$/;
export const DEAD_SUFFIX = "__dead";

export function defineJob<S extends z.ZodType>(def: JobDefinition<S>): JobDefinition<S> {
  if (!JOB_NAME.test(def.name)) throw new Error(`Bad job name: ${def.name}`);
  return def;
}

const registry = new Map<string, JobDefinition>();

export function registerJob(def: JobDefinition<z.ZodType>): void {
  const existing = registry.get(def.name);
  if (existing && existing !== def) throw new Error(`Job already registered: ${def.name}`);
  registry.set(def.name, def);
}

export function getJob(name: string): JobDefinition | undefined {
  return registry.get(name);
}

export function listJobs(): JobDefinition[] {
  return [...registry.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Test helper. */
export function clearJobs(): void {
  registry.clear();
}

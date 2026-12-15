/**
 * The queue contract. Other code (webhook delivery, connectors, automations) codes against `JobQueue` and never imports pg-boss.
 * The web process only enqueues; the worker process (src/worker.ts) runs the handlers.
 */

export interface EnqueueOptions {
  /** Only one waiting or running job per key; a second enqueue with the same key returns null. */
  singletonKey?: string;
  /** Run no earlier than this: a Date, or a number of seconds from now. */
  startAfter?: Date | number;
  /** Higher runs first. */
  priority?: number;
  /** Override the job definition's retry limit for this one job. */
  retryLimit?: number;
}

export interface ScheduleOptions {
  /** IANA time zone. Default Asia/Kolkata. */
  tz?: string;
}

export interface JobQueue {
  /** Add a job. Returns the job id, or null when a singleton key suppressed it. Throws on an unknown job name or an invalid payload. */
  enqueue(name: string, payload?: unknown, options?: EnqueueOptions): Promise<string | null>;
  /** Run a job on a 5 field cron expression (minute hour day-of-month month day-of-week). Replaces an earlier schedule of the same job. */
  schedule(name: string, cron: string, payload?: unknown, options?: ScheduleOptions): Promise<void>;
}

export type JobRunStatus = "running" | "completed" | "failed" | "dead" | "skipped";
export type JobTrigger = "cron" | "enqueue" | "manual";

export interface JobRunSummary {
  id: string;
  jobName: string;
  status: JobRunStatus;
  trigger: JobTrigger;
  attempt: number;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  error: string | null;
  payloadSummary: unknown;
}

export interface ScheduledJobInfo {
  name: string;
  label: string;
  description: string;
  cron: string;
  /** Plain words, for example "Every weekday at 9:00 IST". */
  human: string;
  tz: string;
  nextRun: string | null;
  lastRun: JobRunSummary | null;
}

export interface QueueCounts {
  name: string;
  waiting: number;
  active: number;
  failed: number;
  dead: number;
}

export interface FailedJobInfo {
  queue: string;
  id: string;
  state: "failed" | "dead";
  failedAt: string | null;
  retryCount: number;
  error: string | null;
  payloadSummary: unknown;
}

export interface QueueOverview {
  workers: { running: number; lastSeen: string | null };
  queues: QueueCounts[];
  schedules: ScheduledJobInfo[];
  alert: { active: boolean; queues: string[] };
}

/** Called when a queue's waiting count has grown for 15 minutes. The default hook logs; connectors can add Teams or email later. */
export type QueueAlertHook = (alert: QueueBacklogAlert) => void | Promise<void>;
export interface QueueBacklogAlert {
  queue: string;
  waiting: number;
  since: string;
  minutes: number;
}

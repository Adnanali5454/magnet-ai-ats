/**
 * Backlog alert: when a queue's waiting jobs keep growing for 15 minutes, call the alert hook (plan 11.1). The health sweep job feeds
 * it one sample per run. State lives in this process (the sweep runs in the worker); a restart simply starts a fresh 15 minute window.
 */
import { logLine } from "./runner";
import type { QueueAlertHook, QueueBacklogAlert } from "./types";

export const BACKLOG_WINDOW_MS = 15 * 60_000;

interface Sample {
  at: number;
  waiting: number;
}
const history = new Map<string, Sample[]>();
const alerted = new Map<string, number>();

/** Default hook: a structured warning in the worker log. Connectors (Teams, email) replace it with `setQueueAlertHook`. */
let hook: QueueAlertHook = (a) => logLine("warn", "queue backlog growing", { ...a });

export function setQueueAlertHook(fn: QueueAlertHook): void {
  hook = fn;
}

export function resetBacklogState(): void {
  history.clear();
  alerted.clear();
}

/**
 * Record a sample for a queue. Returns the alert when the waiting count never fell across a window of at least 15 minutes, grew overall,
 * and is above zero. The same queue alerts again only after another 15 minutes.
 */
export async function recordBacklogSample(
  queue: string,
  waiting: number,
  now: number = Date.now(),
): Promise<QueueBacklogAlert | null> {
  const list = (history.get(queue) ?? []).filter(
    (s) => now - s.at <= BACKLOG_WINDOW_MS + 5 * 60_000,
  );
  list.push({ at: now, waiting });
  history.set(queue, list);
  if (waiting <= 0) {
    history.set(queue, [{ at: now, waiting }]);
    alerted.delete(queue);
    return null;
  }
  // the oldest sample at least 15 minutes old marks the start of the window
  const inWindow = list.filter((s) => s.at >= now - BACKLOG_WINDOW_MS - 60_000);
  const first = list.find((s) => now - s.at >= BACKLOG_WINDOW_MS - 60_000);
  if (!first || inWindow.length < 2) return null;
  let growing = true;
  for (let i = 1; i < inWindow.length; i++)
    if (inWindow[i].waiting < inWindow[i - 1].waiting) growing = false;
  if (!growing || waiting <= first.waiting) return null;
  const last = alerted.get(queue);
  if (last !== undefined && now - last < BACKLOG_WINDOW_MS) return null;
  alerted.set(queue, now);
  const alert: QueueBacklogAlert = {
    queue,
    waiting,
    since: new Date(first.at).toISOString(),
    minutes: Math.round((now - first.at) / 60_000),
  };
  try {
    await hook(alert);
  } catch (e) {
    logLine("error", "queue alert hook failed", {
      error: e instanceof Error ? e.message : String(e),
    });
  }
  return alert;
}

export function activeBacklogQueues(): string[] {
  const now = Date.now();
  return [...alerted.entries()].filter(([, t]) => now - t < BACKLOG_WINDOW_MS).map(([q]) => q);
}

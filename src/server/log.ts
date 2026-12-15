/**
 * Structured JSON logger with a request id that follows the work (plan 11.1).
 * One JSON object per line: stdout for debug/info/warn, stderr for error. `withRequestId(id, fn)` keeps the id in AsyncLocalStorage so
 * every line written while handling that request carries it, and outgoing calls can forward it (`currentRequestId()`).
 * Values under secret looking keys are masked. Set LOG_LEVEL=debug|info|warn|error (default info; silent in tests unless LOG_LEVEL is set).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { maskValue } from "./connectors/mask";

type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const store = new AsyncLocalStorage<{ requestId: string }>();

export const REQUEST_ID_HEADER = "x-request-id";

export function newRequestId(): string {
  return randomUUID();
}

/** Accept a caller's id only when it looks like an id (no log injection), else make one. */
export function requestIdFrom(request: Request): string {
  const incoming = request.headers.get(REQUEST_ID_HEADER);
  return incoming && /^[A-Za-z0-9._-]{8,80}$/.test(incoming) ? incoming : newRequestId();
}

export function withRequestId<T>(requestId: string, fn: () => T): T {
  return store.run({ requestId }, fn);
}

export function currentRequestId(): string | undefined {
  return store.getStore()?.requestId;
}

function threshold(): number {
  const configured = process.env.LOG_LEVEL as Level | undefined;
  if (configured && configured in ORDER) return ORDER[configured];
  return process.env.NODE_ENV === "test" ? ORDER.error + 1 : ORDER.info;
}

/** Sinks can be swapped in tests. */
export const sink = {
  out: (line: string) => process.stdout.write(`${line}\n`),
  err: (line: string) => process.stderr.write(`${line}\n`),
};

function write(level: Level, msg: string, fields?: Record<string, unknown>) {
  if (ORDER[level] < threshold()) return;
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    msg,
    requestId: currentRequestId(),
    ...(maskValue(fields ?? {}) as Record<string, unknown>),
  });
  (level === "error" ? sink.err : sink.out)(line);
}

export const log = {
  debug: (msg: string, fields?: Record<string, unknown>) => write("debug", msg, fields),
  info: (msg: string, fields?: Record<string, unknown>) => write("info", msg, fields),
  warn: (msg: string, fields?: Record<string, unknown>) => write("warn", msg, fields),
  error: (msg: string, fields?: Record<string, unknown>) => write("error", msg, fields),
};

export function errorFields(e: unknown): Record<string, unknown> {
  if (e instanceof Error)
    return {
      error: e.message,
      errorName: e.name,
      stack: e.stack?.split("\n").slice(0, 6).join("\n"),
    };
  return { error: String(e) };
}

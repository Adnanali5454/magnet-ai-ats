/**
 * Optional error tracking hook, Sentry and GlitchTip compatible. Set ERROR_TRACKING_DSN (SECRET: it contains a key) to enable; unset means no-op.
 * Sends a minimal event with the envelope API (no SDK dependency). Failures here never affect the request. RELEASE sets the release tag.
 */
import { log } from "../log";

interface Dsn {
  endpoint: string;
  key: string;
}
function parseDsn(raw: string | undefined): Dsn | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    const projectId = u.pathname.split("/").filter(Boolean).pop();
    if (!u.username || !projectId) return null;
    const prefix = u.pathname.split("/").filter(Boolean).slice(0, -1).join("/");
    return {
      endpoint: `${u.protocol}//${u.host}${prefix ? `/${prefix}` : ""}/api/${projectId}/envelope/`,
      key: u.username,
    };
  } catch {
    return null;
  }
}

export const errorTrackingEnabled = () => !!parseDsn(process.env.ERROR_TRACKING_DSN);

export function captureError(e: unknown, tags: Record<string, string | undefined> = {}): void {
  const dsn = parseDsn(process.env.ERROR_TRACKING_DSN);
  if (!dsn) return;
  const err = e instanceof Error ? e : new Error(String(e));
  const eventId = crypto.randomUUID().replace(/-/g, "");
  const event = {
    event_id: eventId,
    timestamp: Date.now() / 1000,
    platform: "node",
    level: "error",
    release: process.env.RELEASE ?? process.env.APP_VERSION,
    environment: process.env.NODE_ENV,
    exception: {
      values: [
        {
          type: err.name,
          value: err.message.slice(0, 500),
          stacktrace: {
            frames: (err.stack ?? "")
              .split("\n")
              .slice(1, 12)
              .map((l) => ({ filename: l.trim().slice(0, 200) })),
          },
        },
      ],
    },
    tags: Object.fromEntries(Object.entries(tags).filter(([, v]) => v)),
  };
  const body = `${JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString() })}\n${JSON.stringify({ type: "event" })}\n${JSON.stringify(event)}`;
  void fetch(dsn.endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/x-sentry-envelope",
      "x-sentry-auth": `Sentry sentry_version=7, sentry_client=magnet/1, sentry_key=${dsn.key}`,
    },
    body,
  }).catch((x) => log.warn("error tracking send failed", { error: String(x?.message ?? x) }));
}

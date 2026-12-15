/**
 * What the integration log may keep of a request or response body. Capture traffic carries candidate data (Meta field_data,
 * mail bodies, sheet rows), so those calls log status, size and timing only. Older rows are redacted again when shown.
 */
import { lt } from "drizzle-orm";
import type { Db } from "../db/client";
import { integrationLogs } from "../db/schema";
import { maskBody } from "./mask";
import type { FetchOptions } from "./types";

/** Connector types whose calls never log bodies unless the caller says otherwise (noBody: false). */
export const NO_BODY_TYPES: ReadonlySet<string> = new Set([
  "meta",
  "linkedin",
  "gupshup",
  "google_workspace",
  "microsoft_365",
  "excel_online",
  "google_sheets",
]);

/** Days integration logs are kept (job integrations.logs-purge). */
export const LOG_RETENTION_DAYS = 30;

export function wantsNoBody(type: string, opts: Pick<FetchOptions, "noBody">): boolean {
  return opts.noBody ?? NO_BODY_TYPES.has(type);
}

export function redactedBody(body: string | null | undefined): string | null {
  if (body == null || body === "") return null;
  return `[body not logged, ${body.length} chars]`;
}

export function bodyForLog(
  body: string | null | undefined,
  known: readonly string[],
  noBody: boolean,
): string | null {
  return noBody ? redactedBody(body) : maskBody(body, known);
}

/** For the connector detail view: bodies of capture connectors are shown redacted even on rows written before this rule. */
export function viewBody(body: string | null, type: string): string | null {
  if (body == null || !NO_BODY_TYPES.has(type) || body.startsWith("[body not logged")) return body;
  return redactedBody(body);
}

/** Delete integration log rows older than the retention window. Returns how many went. */
export async function purgeIntegrationLogs(
  db: Db,
  days = Number(process.env.MAGNET_INTEGRATION_LOG_DAYS ?? LOG_RETENTION_DAYS),
  now = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  const rows = await db
    .delete(integrationLogs)
    .where(lt(integrationLogs.createdAt, cutoff))
    .returning({ id: integrationLogs.id });
  return rows.length;
}

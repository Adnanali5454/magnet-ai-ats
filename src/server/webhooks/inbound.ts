/**
 * Inbound webhooks: /hooks/in/<token>. Per source: optional HMAC check (hex HMAC-SHA256 of the raw body, header configurable, optional
 * "sha256=" prefix), replay protection (a delivery id header or the body hash is accepted once; with HMAC the x-timestamp header, when sent,
 * must be within 5 minutes), a field mapper, and a request log with payload viewer and replay.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { webhookInboundLog, webhookInboundSources } from "../db/schema";
import { maskHeaders } from "../connectors/mask";
import { decryptText, encryptText } from "../security/crypto";
import { writeAudit } from "../services/audit";
import { appUrl } from "../env";
import { emit } from "./outbound";
import { isEventName } from "./events";
import { hmacHex, newSecret } from "./signing";

export class InboundError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export interface MapRule {
  from: string;
  to: string;
  default?: string;
}
const aad = (id: string, what: string) => `webhook_inbound:${id}:${what}`;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const MAX_BODY = 256 * 1024;

export function applyMapper(payload: unknown, rules: MapRule[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const r of rules) {
    let v: unknown = payload;
    for (const part of r.from.split(".")) {
      if (v && typeof v === "object")
        v = (v as Record<string, unknown>)[
          /^\d+$/.test(part) && Array.isArray(v) ? Number(part) : part
        ];
      else {
        v = undefined;
        break;
      }
    }
    out[r.to] = v ?? r.default ?? null;
  }
  return out;
}

export interface SourceView {
  id: string;
  name: string;
  targetEvent: string;
  enabled: boolean;
  hmac: boolean;
  hmacHeader: string;
  mapper: MapRule[];
  lastReceivedAt: string | null;
  url?: string;
}
const view = (s: typeof webhookInboundSources.$inferSelect, token?: string): SourceView => ({
  id: s.id,
  name: s.name,
  targetEvent: s.targetEvent,
  enabled: s.enabled,
  hmac: !!s.hmacSecretEncrypted,
  hmacHeader: s.hmacHeader,
  mapper: s.mapper as MapRule[],
  lastReceivedAt: s.lastReceivedAt?.toISOString() ?? null,
  url: token ? `${appUrl()}/hooks/in/${token}` : undefined,
});

export interface Actor {
  userId: string | null;
  label: string;
  ip?: string | null;
}

export async function createSource(
  db: Db,
  workspaceId: string,
  actor: Actor,
  input: {
    name: string;
    targetEvent?: string;
    mapper?: MapRule[];
    hmac?: boolean;
    hmacHeader?: string;
  },
) {
  const targetEvent = input.targetEvent ?? "lead.received";
  if (!isEventName(targetEvent)) throw new InboundError(`Unknown event: ${targetEvent}`);
  const token = randomBytes(24).toString("base64url");
  const secret = input.hmac ? newSecret() : null;
  const [row] = await db
    .insert(webhookInboundSources)
    .values({
      workspaceId,
      name: input.name,
      tokenHash: sha(token),
      tokenEncrypted: "pending",
      targetEvent,
      mapper: input.mapper ?? [],
      hmacHeader: (input.hmacHeader ?? "x-signature-256").toLowerCase(),
      createdBy: actor.userId,
    })
    .returning();
  await db
    .update(webhookInboundSources)
    .set({
      tokenEncrypted: encryptText(token, aad(row.id, "token")),
      hmacSecretEncrypted: secret ? encryptText(secret, aad(row.id, "hmac")) : null,
    })
    .where(eq(webhookInboundSources.id, row.id));
  await writeAudit(db, {
    workspaceId,
    actorUserId: actor.userId,
    actorLabel: actor.label,
    action: "webhook_source.created",
    entityType: "webhook_source",
    entityId: row.id,
    ip: actor.ip,
    after: { name: input.name, targetEvent },
  });
  return { source: view(row, token), hmacSecret: secret }; // the HMAC secret is shown once
}

export async function listSources(db: Db, workspaceId: string) {
  const rows = await db
    .select()
    .from(webhookInboundSources)
    .where(eq(webhookInboundSources.workspaceId, workspaceId))
    .orderBy(desc(webhookInboundSources.createdAt));
  return rows.map((r) => view(r, decryptText(r.tokenEncrypted, aad(r.id, "token"))));
}

export async function updateSource(
  db: Db,
  workspaceId: string,
  id: string,
  actor: Actor,
  patch: { name?: string; mapper?: MapRule[]; enabled?: boolean; targetEvent?: string },
) {
  if (patch.targetEvent && !isEventName(patch.targetEvent)) throw new InboundError("Unknown event");
  const [row] = await db
    .update(webhookInboundSources)
    .set(patch)
    .where(
      and(eq(webhookInboundSources.id, id), eq(webhookInboundSources.workspaceId, workspaceId)),
    )
    .returning();
  if (!row) throw new InboundError("No such source", 404);
  await writeAudit(db, {
    workspaceId,
    actorUserId: actor.userId,
    actorLabel: actor.label,
    action: "webhook_source.updated",
    entityType: "webhook_source",
    entityId: id,
    ip: actor.ip,
    after: patch,
  });
  return view(row);
}

export async function deleteSource(db: Db, workspaceId: string, id: string, actor: Actor) {
  const r = await db
    .delete(webhookInboundSources)
    .where(
      and(eq(webhookInboundSources.id, id), eq(webhookInboundSources.workspaceId, workspaceId)),
    )
    .returning({ id: webhookInboundSources.id });
  if (!r.length) throw new InboundError("No such source", 404);
  await writeAudit(db, {
    workspaceId,
    actorUserId: actor.userId,
    actorLabel: actor.label,
    action: "webhook_source.deleted",
    entityType: "webhook_source",
    entityId: id,
    ip: actor.ip,
  });
}

function signatureOk(secret: string, header: string | null, body: string): boolean {
  if (!header) return false;
  const given = header.replace(/^sha256=/i, "").trim();
  const want = hmacHex(secret, body);
  const a = Buffer.from(given, "utf8"),
    b = Buffer.from(want, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

async function log(
  db: Db,
  sourceId: string,
  status: string,
  rec: {
    dedupeKey?: string | null;
    headers: Headers;
    payload: string;
    mapped?: unknown;
    error?: string;
    replayOf?: string;
  },
) {
  const [row] = await db
    .insert(webhookInboundLog)
    .values({
      sourceId,
      status,
      dedupeKey: status === "accepted" ? (rec.dedupeKey ?? null) : null,
      headers: maskHeaders(rec.headers),
      payload: rec.payload.slice(0, MAX_BODY),
      mapped: rec.mapped ?? null,
      error: rec.error ?? null,
      replayOf: rec.replayOf ?? null,
    })
    .onConflictDoNothing()
    .returning();
  return row;
}

export interface ReceiveResult {
  status: number;
  body: Record<string, unknown>;
}

/** Handle one POST to /hooks/in/<token>. Always answers in constant shape; never reveals whether a token exists beyond 404. */
export async function receive(
  db: Db,
  token: string,
  rawBody: string,
  headers: Headers,
  opts: { replayOf?: string; skipSignature?: boolean } = {},
): Promise<ReceiveResult> {
  const [src] = await db
    .select()
    .from(webhookInboundSources)
    .where(eq(webhookInboundSources.tokenHash, sha(token)));
  if (!src) return { status: 404, body: { error: "Not found" } };
  if (rawBody.length > MAX_BODY) return { status: 413, body: { error: "Payload too large" } };
  const dedupeKey =
    headers.get("webhook-id") ??
    headers.get("x-delivery-id") ??
    headers.get("x-request-id") ??
    sha(rawBody);
  if (!src.enabled) {
    await log(db, src.id, "disabled", { headers, payload: rawBody });
    return { status: 403, body: { error: "This source is switched off" } };
  }

  const hmacSecret = src.hmacSecretEncrypted
    ? decryptText(src.hmacSecretEncrypted, aad(src.id, "hmac"))
    : null;
  if (hmacSecret && !opts.skipSignature) {
    if (!signatureOk(hmacSecret, headers.get(src.hmacHeader), rawBody)) {
      await log(db, src.id, "rejected_signature", {
        headers,
        payload: rawBody,
        error: "Signature missing or wrong",
      });
      return { status: 401, body: { error: "Invalid signature" } };
    }
    const ts = headers.get("x-timestamp");
    if (ts && !(Math.abs(Date.now() / 1000 - Number(ts)) <= 300)) {
      await log(db, src.id, "rejected_signature", {
        headers,
        payload: rawBody,
        error: "Timestamp outside the 5 minute window",
      });
      return { status: 401, body: { error: "Timestamp too old or too new" } };
    }
  }
  let payload: unknown;
  try {
    payload = rawBody ? JSON.parse(rawBody) : {};
  } catch {
    await log(db, src.id, "invalid_payload", {
      headers,
      payload: rawBody,
      error: "Body is not JSON",
    });
    return { status: 400, body: { error: "Body must be JSON" } };
  }
  const mapped = applyMapper(payload, src.mapper as MapRule[]);
  const rowKey = opts.replayOf ? `replay:${opts.replayOf}:${Date.now()}` : dedupeKey;
  const row = await log(db, src.id, "accepted", {
    dedupeKey: rowKey,
    headers,
    payload: rawBody,
    mapped,
    replayOf: opts.replayOf,
  });
  if (!row) return { status: 200, body: { ok: true, duplicate: true } }; // replay protection: same delivery seen before
  await db
    .update(webhookInboundSources)
    .set({ lastReceivedAt: new Date() })
    .where(eq(webhookInboundSources.id, src.id));
  // raise the event for subscribers and, later, automation triggers
  await emit(db, src.workspaceId, src.targetEvent, {
    source_id: src.id,
    source_name: src.name,
    fields: mapped,
    log_id: row.id,
  });
  return { status: 200, body: { ok: true, id: row.id } };
}

export async function listInboundLog(db: Db, workspaceId: string, sourceId: string, limit = 50) {
  const [src] = await db
    .select()
    .from(webhookInboundSources)
    .where(
      and(
        eq(webhookInboundSources.id, sourceId),
        eq(webhookInboundSources.workspaceId, workspaceId),
      ),
    );
  if (!src) throw new InboundError("No such source", 404);
  const rows = await db
    .select()
    .from(webhookInboundLog)
    .where(eq(webhookInboundLog.sourceId, sourceId))
    .orderBy(desc(webhookInboundLog.createdAt))
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    at: r.createdAt.toISOString(),
    status: r.status,
    error: r.error,
    headers: r.headers,
    payload: r.payload,
    mapped: r.mapped,
    replayOf: r.replayOf,
  }));
}

/** Run a logged request through the source again (new log row, signature check skipped because it is an admin action). */
export async function replayLogged(db: Db, workspaceId: string, logId: string, actor: Actor) {
  const [row] = await db.select().from(webhookInboundLog).where(eq(webhookInboundLog.id, logId));
  if (!row) throw new InboundError("No such request", 404);
  const [src] = await db
    .select()
    .from(webhookInboundSources)
    .where(
      and(
        eq(webhookInboundSources.id, row.sourceId),
        eq(webhookInboundSources.workspaceId, workspaceId),
      ),
    );
  if (!src) throw new InboundError("No such request", 404);
  const token = decryptText(src.tokenEncrypted, aad(src.id, "token"));
  const res = await receive(db, token, row.payload ?? "", new Headers(), {
    replayOf: row.id,
    skipSignature: true,
  });
  await writeAudit(db, {
    workspaceId,
    actorUserId: actor.userId,
    actorLabel: actor.label,
    action: "webhook_inbound.replayed",
    entityType: "webhook_inbound_log",
    entityId: logId,
    ip: actor.ip,
  });
  return res;
}

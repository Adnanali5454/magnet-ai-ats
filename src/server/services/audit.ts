import type { Db } from "../db/client";
import { auditLog } from "../db/schema";

export interface AuditInput {
  workspaceId?: string | null;
  actorUserId?: string | null;
  actorLabel?: string | null;
  action: string;
  entityType?: string;
  entityId?: string;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
  userAgent?: string | null;
}

/** Keys whose values must never reach the audit log. */
const SECRET_KEY = /(secret|password|token|api[_-]?key|credential|authorization|cookie)/i;

export function redactSecrets<T>(value: T): T {
  if (Array.isArray(value)) return value.map(redactSecrets) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        SECRET_KEY.test(k) ? "[redacted]" : redactSecrets(v),
      ]),
    ) as T;
  }
  return value;
}

export async function writeAudit(db: Db, input: AuditInput) {
  await db.insert(auditLog).values({
    workspaceId: input.workspaceId ?? null,
    actorUserId: input.actorUserId ?? null,
    actorLabel: input.actorLabel ?? null,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    before: input.before === undefined ? null : redactSecrets(input.before),
    after: input.after === undefined ? null : redactSecrets(input.after),
    ip: input.ip ?? null,
    userAgent: input.userAgent ?? null,
  });
}

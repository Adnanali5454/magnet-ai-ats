/** Who is acting, and the one error type every ATS service throws (REST maps it to HTTP, MCP to a tool error). */
import { z } from "zod";
import type { Db } from "../db/client";
import { can, type Capability, type RoleKey } from "@/lib/roles";
import { writeAudit } from "../services/audit";
import { emit } from "../webhooks/outbound";

export class AtsError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}
export const E = {
  forbidden: (m = "You are not allowed to do that") => new AtsError(403, "forbidden", m),
  notFound: (m = "Not found") => new AtsError(404, "not_found", m),
  invalid: (m: string, d?: unknown) => new AtsError(400, "invalid_request", m, d),
  conflict: (m: string) => new AtsError(409, "conflict", m),
};

export interface Actor {
  db: Db;
  workspaceId: string;
  userId: string | null;
  email: string;
  name: string;
  roles: RoleKey[];
  /** audit label, for example "asha@example.test" or "mcp:key name" */
  label: string;
  ip?: string | null;
}

export function need(actor: Actor, cap: Capability, msg?: string) {
  if (!can(actor.roles, cap)) throw E.forbidden(msg);
}
export const has = (actor: Actor, ...roles: RoleKey[]) =>
  actor.roles.some((r) => roles.includes(r));

export async function audit(
  actor: Actor,
  action: string,
  entityType: string,
  entityId: string,
  before?: unknown,
  after?: unknown,
) {
  await writeAudit(actor.db, {
    workspaceId: actor.workspaceId,
    actorUserId: actor.userId,
    actorLabel: actor.label,
    action,
    entityType,
    entityId,
    before,
    after,
    ip: actor.ip,
  });
}

/** Best effort: a failing webhook never breaks the recruiter's click. Payloads carry ids plus safe fields (events.ts). */
export async function fire(actor: Actor, type: string, data: Record<string, unknown>) {
  try {
    await emit(actor.db, actor.workspaceId, type, data);
  } catch {
    /* logged by the outbox; never block the action */
  }
}

export const isUuid = (v: unknown): v is string =>
  typeof v === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export function uuidOr404(v: string, what = "record"): string {
  if (!isUuid(v)) throw E.notFound(`No such ${what}`);
  return v;
}

/** Next human code like REQ-0007 (counts existing rows; the unique index catches a race and the caller retries). */
export function formatCode(prefix: string, n: number) {
  return `${prefix}-${String(n).padStart(4, "0")}`;
}

/** Postgres unique violation (23505), optionally for one named constraint. Drizzle wraps the driver error in `cause`. */
export function isUniqueViolation(e: unknown, constraint?: string): boolean {
  const c = ((e as { cause?: unknown })?.cause ?? e) as { code?: string; constraint_name?: string };
  return c?.code === "23505" && (!constraint || c.constraint_name === constraint);
}

/**
 * A patch schema from a create schema: defaults removed, every field optional. zod keeps `.default()` inside `.partial()`, which would
 * silently reset fields that the caller did not send, so patch schemas must be built with this helper.
 */
type PatchShape<S extends z.ZodRawShape> = {
  [K in keyof S]: S[K] extends z.ZodDefault<infer I extends z.ZodType>
    ? z.ZodOptional<I>
    : z.ZodOptional<S[K]>;
};
export function patchOf<S extends z.ZodRawShape>(o: z.ZodObject<S>): z.ZodObject<PatchShape<S>> {
  const shape = Object.fromEntries(
    Object.entries(o.shape).map(([k, v]) => [
      k,
      (v instanceof z.ZodDefault ? v.unwrap() : v) as z.ZodType,
    ]),
  );
  return z.object(shape).partial() as never;
}

/** Run `fn` with an actor whose db is one transaction (multi-step writes commit or roll back together). Audit and webhooks stay outside. */
export function inTx<T>(actor: Actor, fn: (a: Actor) => Promise<T>): Promise<T> {
  return actor.db.transaction((tx) => fn({ ...actor, db: tx as unknown as Db }));
}

/** API keys: created, rotated, revoked, authenticated. Only a SHA-256 hash is stored; the plaintext is returned once. */
import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { apiKeys, users } from "../db/schema";
import { rolesOfUser } from "../services/bootstrap";
import { writeAudit } from "../services/audit";
import type { RoleKey } from "@/lib/roles";

export const KEY_PREFIX = "mgk_";
export type KeyScope = "read" | "write";

export const hashKey = (plain: string) => createHash("sha256").update(plain).digest("hex");
const newPlain = () => `${KEY_PREFIX}${randomBytes(32).toString("base64url")}`;

export interface KeyActor {
  userId: string;
  label: string;
  ip?: string | null;
}

export interface ApiKeyView {
  id: string;
  name: string;
  prefix: string;
  scopes: KeyScope[];
  rateLimitPerMin: number;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}
const view = (k: typeof apiKeys.$inferSelect): ApiKeyView => ({
  id: k.id,
  name: k.name,
  prefix: k.prefix,
  scopes: k.scopes as KeyScope[],
  rateLimitPerMin: k.rateLimitPerMin,
  lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
  expiresAt: k.expiresAt?.toISOString() ?? null,
  revokedAt: k.revokedAt?.toISOString() ?? null,
  createdAt: k.createdAt.toISOString(),
});

export async function createApiKey(
  db: Db,
  workspaceId: string,
  actor: KeyActor,
  input: { name: string; scopes: KeyScope[]; rateLimitPerMin?: number; expiresAt?: Date | null },
): Promise<{ key: ApiKeyView; plaintext: string }> {
  const plaintext = newPlain();
  const [row] = await db
    .insert(apiKeys)
    .values({
      workspaceId,
      name: input.name,
      prefix: plaintext.slice(0, 12),
      keyHash: hashKey(plaintext),
      scopes: [...new Set(input.scopes)],
      rateLimitPerMin: input.rateLimitPerMin ?? 120,
      createdBy: actor.userId,
      actAsUserId: actor.userId,
      expiresAt: input.expiresAt ?? null,
    })
    .returning();
  await writeAudit(db, {
    workspaceId,
    actorUserId: actor.userId,
    actorLabel: actor.label,
    action: "api_key.created",
    entityType: "api_key",
    entityId: row.id,
    ip: actor.ip,
    after: { name: input.name, scopes: input.scopes },
  });
  return { key: view(row), plaintext };
}

export async function listApiKeys(db: Db, workspaceId: string): Promise<ApiKeyView[]> {
  return (
    await db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.workspaceId, workspaceId))
      .orderBy(desc(apiKeys.createdAt))
  ).map(view);
}

/** New secret for the same key row: the old value stops working at once. */
export async function rotateApiKey(db: Db, workspaceId: string, id: string, actor: KeyActor) {
  const plaintext = newPlain();
  const [row] = await db
    .update(apiKeys)
    .set({ keyHash: hashKey(plaintext), prefix: plaintext.slice(0, 12), revokedAt: null })
    .where(and(eq(apiKeys.id, id), eq(apiKeys.workspaceId, workspaceId)))
    .returning();
  if (!row) return null;
  await writeAudit(db, {
    workspaceId,
    actorUserId: actor.userId,
    actorLabel: actor.label,
    action: "api_key.rotated",
    entityType: "api_key",
    entityId: id,
    ip: actor.ip,
  });
  return { key: view(row), plaintext };
}

export async function revokeApiKey(db: Db, workspaceId: string, id: string, actor: KeyActor) {
  const [row] = await db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKeys.id, id), eq(apiKeys.workspaceId, workspaceId)))
    .returning();
  if (!row) return null;
  await writeAudit(db, {
    workspaceId,
    actorUserId: actor.userId,
    actorLabel: actor.label,
    action: "api_key.revoked",
    entityType: "api_key",
    entityId: id,
    ip: actor.ip,
  });
  return view(row);
}

export interface KeyAuth {
  keyId: string;
  keyName: string;
  workspaceId: string;
  scopes: KeyScope[];
  rateLimitPerMin: number;
  user: { id: string; email: string; name: string; roles: RoleKey[] } | null;
}

/** Look up a plaintext key. Null when unknown, revoked, expired or the acting user is disabled. Updates last_used_at (at most once a minute). */
export async function authenticateKey(
  db: Db,
  plain: string | null | undefined,
): Promise<KeyAuth | null> {
  if (!plain || !plain.startsWith(KEY_PREFIX)) return null;
  const [k] = await db
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.keyHash, hashKey(plain)));
  if (!k || k.revokedAt || (k.expiresAt && k.expiresAt < new Date())) return null;
  let user: KeyAuth["user"] = null;
  if (k.actAsUserId) {
    const [u] = await db.select().from(users).where(eq(users.id, k.actAsUserId));
    if (!u || !u.active) return null;
    user = {
      id: u.id,
      email: u.email,
      name: u.name,
      roles: await rolesOfUser(db, k.workspaceId, u.id),
    };
  }
  if (!k.lastUsedAt || Date.now() - k.lastUsedAt.getTime() > 60_000)
    await db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, k.id));
  return {
    keyId: k.id,
    keyName: k.name,
    workspaceId: k.workspaceId,
    scopes: k.scopes as KeyScope[],
    rateLimitPerMin: k.rateLimitPerMin,
    user,
  };
}

export function bearerOf(request: Request): string | null {
  const h = request.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  return m ? m[1].trim() : request.headers.get("x-api-key");
}

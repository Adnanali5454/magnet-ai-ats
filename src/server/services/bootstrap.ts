import { ensureAtsDefaults } from "../ats/crm";
/** Idempotent base data: the seven roles and the Internal workspace. Used by setup, the seed and the tests. */
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { roles, userRoles, users, workspaces } from "../db/schema";
import { ROLE_DEFINITIONS, type RoleKey } from "@/lib/roles";

export const INTERNAL_WORKSPACE_SLUG = "internal";

export async function ensureRoles(db: Db) {
  for (const r of ROLE_DEFINITIONS) {
    await db
      .insert(roles)
      .values({ key: r.key, name: r.name, description: r.description })
      .onConflictDoUpdate({ target: roles.key, set: { name: r.name, description: r.description } });
  }
}

export async function ensureInternalWorkspace(db: Db) {
  await db
    .insert(workspaces)
    .values({ slug: INTERNAL_WORKSPACE_SLUG, name: "Internal", kind: "internal" })
    .onConflictDoNothing({ target: workspaces.slug });
  const [ws] = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.slug, INTERNAL_WORKSPACE_SLUG));
  return ws;
}

export async function bootstrap(db: Db) {
  await ensureRoles(db);
  const ws = await ensureInternalWorkspace(db);
  await ensureAtsDefaults(db, ws.id);
  return ws;
}

export async function upsertUser(db: Db, input: { email: string; name: string }) {
  const email = input.email.trim().toLowerCase();
  await db
    .insert(users)
    .values({ email, name: input.name })
    .onConflictDoUpdate({ target: users.email, set: { name: input.name } });
  const [u] = await db.select().from(users).where(eq(users.email, email));
  return u;
}

/** Replace the user's roles in a workspace with exactly this set. */
export async function setUserRoles(
  db: Db,
  workspaceId: string,
  userId: string,
  keys: readonly RoleKey[],
) {
  const all = await db.select().from(roles);
  const wanted = all.filter((r) => (keys as readonly string[]).includes(r.key));
  await db
    .delete(userRoles)
    .where(and(eq(userRoles.workspaceId, workspaceId), eq(userRoles.userId, userId)));
  if (wanted.length) {
    await db.insert(userRoles).values(wanted.map((r) => ({ workspaceId, userId, roleId: r.id })));
  }
}

export async function rolesOfUser(db: Db, workspaceId: string, userId: string): Promise<RoleKey[]> {
  const rows = await db
    .select({ key: roles.key })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(and(eq(userRoles.workspaceId, workspaceId), eq(userRoles.userId, userId)));
  return rows.map((r) => r.key as RoleKey);
}

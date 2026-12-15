/**
 * After the Microsoft account is proven, decide whether this person may use Magnet and with which roles.
 * Rules: allowed domain, then the HRIS bridge `access` answer (fail closed), then the role mapping.
 * Unknown, disabled, wrong-domain and "no mapped role" all end in the same "no access" outcome (no oracle); the real reason goes to the audit log.
 * If the bridge is down, only people whose roles were refreshed in the last 24 hours may continue (grace, logged).
 */
import { eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { staffAccess, users } from "../db/schema";
import { BridgeError, bridge, type BridgeAccess } from "../hris/bridge";
import { bootstrap, rolesOfUser, setUserRoles } from "../services/bootstrap";
import { writeAudit } from "../services/audit";
import { domainAllowed, getAllowedDomains, getRoleMapping, mapRoles } from "./policy";
import type { RoleKey } from "@/lib/roles";

/** Addresses (comma separated, lower case) that become Magnet Admin before the HRIS bridge exists. Empty by default. */
export const bootstrapAdmins = (): string[] =>
  (process.env.MAGNET_BOOTSTRAP_ADMINS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

export const GRACE_MS = 24 * 60 * 60 * 1000;

export type SignInResult =
  | { ok: true; userId: string; roles: RoleKey[]; grace: boolean }
  | { ok: false; reason: "no_access" | "unavailable" };

export interface SignInInput {
  email: string;
  name?: string | null;
  entraObjectId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  now?: Date;
}

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().join() === [...b].sort().join();

export async function completeStaffSignIn(db: Db, input: SignInInput): Promise<SignInResult> {
  const ws = await bootstrap(db);
  const now = input.now ?? new Date();
  const email = input.email.trim().toLowerCase();
  const ctx = { ip: input.ip ?? null, userAgent: input.userAgent ?? null };
  const deny = async (reason: string, extra: Record<string, unknown> = {}, userId?: string) => {
    await writeAudit(db, {
      workspaceId: ws.id,
      actorUserId: userId ?? null,
      actorLabel: email,
      action: "auth.denied",
      entityType: "user",
      entityId: userId,
      after: { reason, ...extra },
      ...ctx,
    });
  };

  if (!domainAllowed(email, await getAllowedDomains(db, ws.id))) {
    await deny("domain_not_allowed");
    return { ok: false, reason: "no_access" };
  }

  const [existing] = await db.select().from(users).where(eq(users.email, email));
  if (existing && !existing.active) {
    await deny("user_disabled_in_magnet", {}, existing.id);
    return { ok: false, reason: "no_access" };
  }
  // an Entra account is bound to one Magnet user: refuse a different object id for a known email
  if (
    existing?.entraObjectId &&
    input.entraObjectId &&
    existing.entraObjectId !== input.entraObjectId
  ) {
    await deny("entra_account_mismatch", {}, existing.id);
    return { ok: false, reason: "no_access" };
  }
  if (input.entraObjectId) {
    const [byOid] = await db
      .select()
      .from(users)
      .where(eq(users.entraObjectId, input.entraObjectId));
    if (byOid && byOid.email !== email) {
      await deny("entra_account_mismatch", {}, byOid.id);
      return { ok: false, reason: "no_access" };
    }
  }

  let access: BridgeAccess | null = null;
  let bridgeError: BridgeError | null = null;
  try {
    access = await bridge.access(email);
  } catch (e) {
    bridgeError = e instanceof BridgeError ? e : new BridgeError("unavailable");
  }

  const [acc] = existing
    ? await db.select().from(staffAccess).where(eq(staffAccess.userId, existing.id))
    : [];

  // First-admin bootstrap: only while the HRIS bridge is NOT configured at all, and only for an address the operator listed in
  // MAGNET_BOOTSTRAP_ADMINS. The person still has to pass the Microsoft sign-in and the allowed domain. Once the bridge is configured
  // this path is closed and roles come from HRIS only.
  if (bridgeError?.code === "not_configured" && bootstrapAdmins().includes(email)) {
    const name = (input.name || email.split("@")[0]).slice(0, 120);
    await db
      .insert(users)
      .values({ email, name })
      .onConflictDoUpdate({ target: users.email, set: { name } });
    const [user] = await db.select().from(users).where(eq(users.email, email));
    const before = await rolesOfUser(db, ws.id, user.id);
    const roles: RoleKey[] = ["magnet_admin"];
    if (!same(before, roles)) {
      await setUserRoles(db, ws.id, user.id, roles);
      await writeAudit(db, {
        workspaceId: ws.id,
        actorUserId: user.id,
        actorLabel: email,
        action: "auth.roles_changed",
        entityType: "user",
        entityId: user.id,
        before: { roles: before },
        after: { roles, source: "bootstrap_admins" },
        ...ctx,
      });
    }
    await finish(db, ws.id, user.id, email, input, now, ctx);
    await writeAudit(db, {
      workspaceId: ws.id,
      actorUserId: user.id,
      actorLabel: email,
      action: "auth.bootstrap_admin",
      entityType: "user",
      entityId: user.id,
      after: { note: "bridge not configured; address listed in MAGNET_BOOTSTRAP_ADMINS" },
      ...ctx,
    });
    return { ok: true, userId: user.id, roles, grace: false };
  }

  if (bridgeError || !access) {
    const fresh =
      acc?.rolesRefreshedAt && now.getTime() - acc.rolesRefreshedAt.getTime() < GRACE_MS;
    if (existing && fresh) {
      const roles = await rolesOfUser(db, ws.id, existing.id);
      await finish(db, ws.id, existing.id, email, input, now, ctx);
      await writeAudit(db, {
        workspaceId: ws.id,
        actorUserId: existing.id,
        actorLabel: email,
        action: "auth.bridge_grace",
        entityType: "user",
        entityId: existing.id,
        after: {
          bridge: bridgeError?.code ?? "unavailable",
          rolesRefreshedAt: acc!.rolesRefreshedAt,
        },
        ...ctx,
      });
      if (roles.length) return { ok: true, userId: existing.id, roles, grace: true };
    }
    await deny("bridge_unavailable", { bridge: bridgeError?.code ?? "unavailable" }, existing?.id);
    return { ok: false, reason: "unavailable" };
  }

  const mapped = access.found ? mapRoles(access.roles, await getRoleMapping(db, ws.id)) : [];
  if (!access.found || mapped.length === 0) {
    // an offboarded or unmapped person loses their roles at once
    if (existing) {
      const before = await rolesOfUser(db, ws.id, existing.id);
      if (before.length) {
        await setUserRoles(db, ws.id, existing.id, []);
        await writeAudit(db, {
          workspaceId: ws.id,
          actorUserId: existing.id,
          actorLabel: email,
          action: "auth.roles_changed",
          entityType: "user",
          entityId: existing.id,
          before: { roles: before },
          after: { roles: [], source: "hris" },
          ...ctx,
        });
      }
    }
    await deny(
      access.found ? "no_mapped_role" : "unknown_or_disabled_in_hris",
      {},
      existing?.id,
    );
    return { ok: false, reason: "no_access" };
  }

  const name = (access.name || input.name || email.split("@")[0]).slice(0, 120);
  await db
    .insert(users)
    .values({ email, name })
    .onConflictDoUpdate({ target: users.email, set: { name } });
  const [user] = await db.select().from(users).where(eq(users.email, email));

  const before = await rolesOfUser(db, ws.id, user.id);
  if (!same(before, mapped)) {
    await setUserRoles(db, ws.id, user.id, mapped);
    await writeAudit(db, {
      workspaceId: ws.id,
      actorUserId: user.id,
      actorLabel: email,
      action: "auth.roles_changed",
      entityType: "user",
      entityId: user.id,
      before: { roles: before },
      after: { roles: mapped, bridgeRoles: access.roles, source: "hris" },
      ...ctx,
    });
  }
  await db
    .insert(staffAccess)
    .values({
      userId: user.id,
      bridgeRoles: access.roles,
      department: access.department ?? null,
      employeeId: access.employee ?? null,
      reportsToEmail: access.reports_to_email ?? null,
      rolesRefreshedAt: now,
    })
    .onConflictDoUpdate({
      target: staffAccess.userId,
      set: {
        bridgeRoles: access.roles,
        department: access.department ?? null,
        employeeId: access.employee ?? null,
        reportsToEmail: access.reports_to_email ?? null,
        rolesRefreshedAt: now,
      },
    });
  await finish(db, ws.id, user.id, email, input, now, ctx);
  return { ok: true, userId: user.id, roles: mapped, grace: false };
}

/** Bind the Entra object id on first sign-in, stamp the login time and write the sign-in audit row. */
async function finish(
  db: Db,
  workspaceId: string,
  userId: string,
  email: string,
  input: SignInInput,
  now: Date,
  ctx: { ip: string | null; userAgent: string | null },
) {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  const first = !u.entraObjectId && !!input.entraObjectId;
  await db
    .update(users)
    .set({
      lastLoginAt: now,
      ...(first ? { entraObjectId: input.entraObjectId } : {}),
    })
    .where(eq(users.id, userId));
  await writeAudit(db, {
    workspaceId,
    actorUserId: userId,
    actorLabel: email,
    action: "auth.sign_in",
    entityType: "user",
    entityId: userId,
    after: { method: "microsoft", firstEntraSignIn: first },
    ...ctx,
  });
}

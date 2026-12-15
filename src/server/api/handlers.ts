/**
 * Plain Request -> Response handlers. The route files in src/routes/api/ only mount these, so tests can call them directly.
 * Part 2 adds the REST API skeleton (OpenAPI) and the MCP server beside this file.
 */
import { eq, sql } from "drizzle-orm";
import { users } from "../db/schema";
import { z } from "zod";
import { getDb } from "../db/client";
import { appVersion } from "../env";
import {
  clearSessionCookieHeader,
  createSessionToken,
  sessionCookieHeader,
} from "../security/session";
import { devLoginEnabled } from "../security/dev-login";
import { entraConfig } from "../auth/entra";
import { bootstrap, setUserRoles, upsertUser } from "../services/bootstrap";
import { writeAudit } from "../services/audit";
import { getHomeCounts } from "../services/home";
import { extraHealth } from "./health-extra";
import { clientIp, currentUser, json, sameOrigin } from "./http";
import { ROLE_KEYS } from "@/lib/roles";

export async function health(_request?: Request): Promise<Response> {
  let dbOk = false;
  try {
    await getDb().execute(sql`select 1`);
    dbOk = true;
  } catch {
    dbOk = false;
  }
  return json(
    {
      status: dbOk ? "ok" : "degraded",
      version: appVersion(),
      db: dbOk ? "ok" : "error",
      ...(await extraHealth()),
      time: new Date().toISOString(),
    },
    { status: dbOk ? 200 : 503 },
  );
}

export async function session(request: Request): Promise<Response> {
  const user = await currentUser(request);
  if (!user) return json({ error: "Not signed in" }, { status: 401 });
  return json({ user, devLogin: devLoginEnabled() });
}

export async function loginInfo(_request?: Request): Promise<Response> {
  return json({ devLogin: devLoginEnabled(), roles: ROLE_KEYS, microsoft: !!entraConfig() });
}

const devLoginBody = z.object({
  email: z.string().trim().toLowerCase().max(200).pipe(z.email()),
  name: z.string().trim().min(1).max(120).optional(),
  role: z.enum(ROLE_KEYS),
});

/** "asha.admin@example.test" -> "Asha Admin" (dev sign-in only, for people who are not in the database yet). */
export function nameFromEmail(email: string): string {
  return email
    .split("@")[0]
    .split(/[._-]+/)
    .filter(Boolean)
    .map((p) => p[0].toUpperCase() + p.slice(1))
    .join(" ");
}

export async function devLogin(request: Request): Promise<Response> {
  if (!devLoginEnabled()) return json({ error: "Not found" }, { status: 404 });
  if (!sameOrigin(request)) return json({ error: "Request origin not allowed" }, { status: 403 });
  const parsed = devLoginBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return json({ error: "Enter a valid email and pick a role" }, { status: 400 });
  const { email, role } = parsed.data;
  const db = getDb();
  const ws = await bootstrap(db);
  const [existing] = await db.select().from(users).where(eq(users.email, email));
  const user = await upsertUser(db, {
    email,
    name: parsed.data.name ?? existing?.name ?? nameFromEmail(email),
  });
  await setUserRoles(db, ws.id, user.id, [role]);
  await writeAudit(db, {
    workspaceId: ws.id,
    actorUserId: user.id,
    actorLabel: email,
    action: "auth.dev_login",
    entityType: "user",
    entityId: user.id,
    after: { role },
    ip: clientIp(request),
    userAgent: request.headers.get("user-agent"),
  });
  return json(
    { ok: true },
    { headers: { "set-cookie": sessionCookieHeader(createSessionToken(user.id)) } },
  );
}

export async function logout(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return json({ error: "Request origin not allowed" }, { status: 403 });
  return json({ ok: true }, { headers: { "set-cookie": clearSessionCookieHeader() } });
}

export async function home(request: Request): Promise<Response> {
  const user = await currentUser(request);
  if (!user) return json({ error: "Not signed in" }, { status: 401 });
  return json(await getHomeCounts(getDb(), user));
}

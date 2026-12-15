import { getDb } from "../db/client";
import { rolesOfUser, INTERNAL_WORKSPACE_SLUG } from "../services/bootstrap";
import { readCookie, SESSION_COOKIE, verifySessionToken } from "../security/session";
import { eq } from "drizzle-orm";
import { users, workspaces } from "../db/schema";
import type { RoleKey } from "@/lib/roles";
import { runStartupChecks } from "../startup";
import { appUrl } from "../env";

export function json(
  body: unknown,
  init: ResponseInit & { headers?: Record<string, string> } = {},
): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...(init.headers ?? {}),
    },
  });
}

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  workspaceId: string;
  workspaceName: string;
  roles: RoleKey[];
}

/** The signed-in user for this request, or null. Loads roles from the database every time. */
export async function currentUser(request: Request): Promise<SessionUser | null> {
  runStartupChecks();
  const payload = verifySessionToken(readCookie(request.headers.get("cookie"), SESSION_COOKIE));
  if (!payload) return null;
  const db = getDb();
  const [u] = await db.select().from(users).where(eq(users.id, payload.uid));
  if (!u || !u.active) return null;
  const [ws] = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.slug, INTERNAL_WORKSPACE_SLUG));
  if (!ws) return null;
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    workspaceId: ws.id,
    workspaceName: ws.name,
    roles: await rolesOfUser(db, ws.id, u.id),
  };
}

/**
 * Client address behind our own reverse proxies. TRUSTED_PROXY_HOPS (default 1) is how many proxies append to X-Forwarded-For:
 * the address is read that many entries from the RIGHT, so a value the caller put at the front of the header cannot be spoofed.
 * 0 means no proxy is trusted and the header is ignored.
 */
export function clientIp(request: Request): string | null {
  const raw = process.env.TRUSTED_PROXY_HOPS;
  const hops = raw !== undefined && /^\d+$/.test(raw.trim()) ? Number(raw) : 1;
  if (hops <= 0) return null;
  const parts = (request.headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  if (!parts.length) return null;
  return parts[Math.max(0, parts.length - hops)] ?? null;
}

/**
 * Same-origin check for state-changing requests (CSRF defence together with SameSite=Lax).
 * Behind the TLS-terminating reverse proxy the request URL says http://host while the browser's Origin header says https://host,
 * so the Origin is also accepted when it is exactly the configured public origin (APP_URL) or the careers origin (CAREERS_PUBLIC_URL).
 * Those are operator settings, so a page on another site cannot claim them.
 */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  if (origin === new URL(request.url).origin) return true;
  for (const configured of [appUrl(), process.env.CAREERS_PUBLIC_URL]) {
    if (!configured) continue;
    try {
      if (origin === new URL(configured).origin) return true;
    } catch {
      /* an unusable setting never allows anything */
    }
  }
  return false;
}

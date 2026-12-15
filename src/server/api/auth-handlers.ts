/** Staff sign-in (Microsoft Entra) and the Settings > Sign-in admin API. Request -> Response so tests call them directly. */
import { desc, like } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../db/client";
import { auditLog } from "../db/schema";
import {
  redirectUri,
  buildAuthorizeUrl,
  emailFromClaims,
  entraConfig,
  exchangeCode,
  newAuthRequest,
  verifyIdToken,
  EntraError,
} from "../auth/entra";
import { completeStaffSignIn } from "../auth/signin";
import {
  BRIDGE_ROLES,
  BRIDGE_ROLE_LABELS,
  DEFAULT_ROLE_MAPPING,
  getAllowedDomains,
  getRoleMapping,
  setAllowedDomains,
  setRoleMapping,
} from "../auth/policy";
import { BridgeError, bridge, describeBridge } from "../hris/bridge";
import { orgCacheSummary, refreshOrgCache } from "../hris/org-cache";
import { isProduction } from "../env";
import { createSessionToken, readCookie, sessionCookieHeader } from "../security/session";
import { signPayload, verifyPayload } from "../security/signing";
import { bootstrap } from "../services/bootstrap";
import { writeAudit } from "../services/audit";
import { clientIp, currentUser, json, sameOrigin } from "./http";
import { can } from "@/lib/roles";

const OIDC_COOKIE = "magnet_oidc";
const OIDC_LABEL = "oidc-state-v1";
const OIDC_TTL_SECONDS = 10 * 60;

interface OidcState {
  state: string;
  nonce: string;
  verifier: string;
  next?: string;
  exp: number;
}

const cookieAttrs = (maxAge: number) =>
  `Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isProduction() ? "; Secure" : ""}`;

function redirect(to: string, cookies: string[] = []): Response {
  const h = new Headers({ location: to, "cache-control": "no-store" });
  for (const c of cookies) h.append("set-cookie", c);
  return new Response(null, { status: 302, headers: h });
}

const safeNext = (n: string | null | undefined) =>
  n && n.startsWith("/") && !n.startsWith("//") && !n.startsWith("/api/") ? n : undefined;

export async function microsoftStart(request: Request): Promise<Response> {
  const cfg = entraConfig();
  if (!cfg) return redirect("/auth?error=microsoft_not_configured");
  const r = newAuthRequest();
  const next = safeNext(new URL(request.url).searchParams.get("next"));
  const cookie = signPayload(OIDC_LABEL, {
    state: r.state,
    nonce: r.nonce,
    verifier: r.verifier,
    next,
    exp: Math.floor(Date.now() / 1000) + OIDC_TTL_SECONDS,
  } satisfies OidcState);
  return redirect(buildAuthorizeUrl(cfg, r), [
    `${OIDC_COOKIE}=${cookie}; ${cookieAttrs(OIDC_TTL_SECONDS)}`,
  ]);
}

export async function microsoftCallback(request: Request): Promise<Response> {
  const clear = `${OIDC_COOKIE}=; ${cookieAttrs(0)}`;
  const cfg = entraConfig();
  if (!cfg) return redirect("/auth?error=microsoft_not_configured", [clear]);
  const db = getDb();
  const ws = await bootstrap(db);
  const ctx = { ip: clientIp(request), userAgent: request.headers.get("user-agent") };
  const fail = async (reason: string, to = "/auth?error=microsoft_failed") => {
    await writeAudit(db, {
      workspaceId: ws.id,
      actorLabel: "microsoft sign-in",
      action: "auth.denied",
      entityType: "user",
      after: { reason },
      ...ctx,
    });
    return redirect(to, [clear]);
  };

  const q = new URL(request.url).searchParams;
  const saved = verifyPayload<OidcState>(
    OIDC_LABEL,
    readCookie(request.headers.get("cookie"), OIDC_COOKIE),
  );
  if (!saved) return fail("state_cookie_missing_or_expired", "/auth?error=expired");
  const gotState = q.get("state") ?? "";
  if (gotState.length !== saved.state.length || gotState !== saved.state) return fail("bad_state");
  if (q.get("error"))
    return fail(`provider_error_${(q.get("error") ?? "").slice(0, 40).replace(/\W/g, "_")}`);
  const code = q.get("code");
  if (!code) return fail("no_code");

  let claims;
  try {
    const idToken = await exchangeCode(cfg, code, saved.verifier);
    claims = await verifyIdToken(cfg, idToken, saved.nonce);
  } catch (e) {
    return fail(e instanceof EntraError ? e.code : "token_error");
  }
  const email = emailFromClaims(claims);
  if (!email) return fail("no_usable_email");

  const result = await completeStaffSignIn(db, {
    email,
    name: claims.name,
    entraObjectId: claims.oid,
    ...ctx,
  });
  if (!result.ok)
    return redirect(result.reason === "unavailable" ? "/no-access?why=unavailable" : "/no-access", [
      clear,
    ]);
  return redirect(saved.next ?? "/", [
    sessionCookieHeader(createSessionToken(result.userId)),
    clear,
  ]);
}

// ---- Settings > Sign-in --------------------------------------------------------------------------------------------------------------

async function adminOnly(
  request: Request,
  write: boolean,
): Promise<
  | { error: Response; user?: undefined }
  | { error?: undefined; user: NonNullable<Awaited<ReturnType<typeof currentUser>>> }
> {
  const user = await currentUser(request);
  if (!user) return { error: json({ error: "Not signed in" }, { status: 401 }) };
  if (!can(user.roles, "settings.manage"))
    return {
      error: json({ error: "Only a Magnet Admin can change sign-in settings" }, { status: 403 }),
    };
  if (write && !sameOrigin(request))
    return { error: json({ error: "Request origin not allowed" }, { status: 403 }) };
  return { user };
}

export async function signinSettings(request: Request): Promise<Response> {
  const g = await adminOnly(request, false);
  if (g.error) return g.error;
  const db = getDb();
  const ws = g.user.workspaceId;
  const recent = await db
    .select()
    .from(auditLog)
    .where(like(auditLog.action, "auth.%"))
    .orderBy(desc(auditLog.createdAt))
    .limit(25);
  return json({
    entra: {
      configured: !!entraConfig(),
      redirectUri: redirectUri(),
      envNames: ["MS_CLIENT_ID", "MS_TENANT_ID", "MS_CLIENT_SECRET"],
    },
    allowedDomains: await getAllowedDomains(db, ws),
    roleMapping: await getRoleMapping(db, ws),
    defaultRoleMapping: DEFAULT_ROLE_MAPPING,
    bridgeRoles: BRIDGE_ROLES.map((k) => ({ key: k, label: BRIDGE_ROLE_LABELS[k] })),
    bridge: describeBridge(),
    org: await orgCacheSummary(db, ws),
    recent: recent.map((r) => ({
      id: r.id,
      at: r.createdAt,
      action: r.action,
      who: r.actorLabel,
      reason: (r.after as { reason?: string } | null)?.reason ?? null,
    })),
  });
}

const saveBody = z.object({
  allowedDomains: z.array(z.string().max(253)).max(20).optional(),
  roleMapping: z.record(z.string(), z.array(z.string())).optional(),
});

export async function saveSigninSettings(request: Request): Promise<Response> {
  const g = await adminOnly(request, true);
  if (g.error) return g.error;
  const parsed = saveBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return json(
      { error: "That does not look right. Check the domains and roles." },
      { status: 400 },
    );
  const db = getDb();
  const ws = g.user.workspaceId;
  try {
    const before = {
      allowedDomains: await getAllowedDomains(db, ws),
      roleMapping: await getRoleMapping(db, ws),
    };
    if (parsed.data.allowedDomains)
      await setAllowedDomains(db, ws, parsed.data.allowedDomains, g.user.id);
    if (parsed.data.roleMapping) await setRoleMapping(db, ws, parsed.data.roleMapping, g.user.id);
    await writeAudit(db, {
      workspaceId: ws,
      actorUserId: g.user.id,
      actorLabel: g.user.email,
      action: "settings.signin_changed",
      before,
      after: {
        allowedDomains: await getAllowedDomains(db, ws),
        roleMapping: await getRoleMapping(db, ws),
      },
      ip: clientIp(request),
      userAgent: request.headers.get("user-agent"),
    });
  } catch (e) {
    return json({ error: (e as Error).message }, { status: 400 });
  }
  return signinSettings(request);
}

export async function testBridge(request: Request): Promise<Response> {
  const g = await adminOnly(request, true);
  if (g.error) return g.error;
  const t0 = Date.now();
  try {
    const h = await bridge.health();
    return json({ ok: true, serviceUser: h.service_user ?? null, ms: Date.now() - t0 });
  } catch (e) {
    const be = e instanceof BridgeError ? e : new BridgeError("unavailable");
    return json({ ok: false, code: be.code, message: be.message, ms: Date.now() - t0 });
  }
}

export async function refreshOrg(request: Request): Promise<Response> {
  const g = await adminOnly(request, true);
  if (g.error) return g.error;
  try {
    const counts = await refreshOrgCache(getDb(), g.user.workspaceId);
    await writeAudit(getDb(), {
      workspaceId: g.user.workspaceId,
      actorUserId: g.user.id,
      actorLabel: g.user.email,
      action: "settings.org_refreshed",
      after: counts,
    });
    return json({ ok: true, counts });
  } catch (e) {
    const be = e instanceof BridgeError ? e : new BridgeError("unavailable");
    return json({ ok: false, message: be.message });
  }
}

/**
 * Microsoft Entra sign-in: OpenID Connect authorization code flow with PKCE, written as a small client (no extra dependency).
 * Env: MS_CLIENT_ID, MS_TENANT_ID (a tenant GUID), MS_CLIENT_SECRET. Redirect URI to register: {APP_URL}/api/auth/callback/microsoft.
 * The id token is verified fully: RS256 signature against the tenant JWKS, issuer, tenant id (tid), audience, nonce, expiry / not-before.
 */
import {
  createHash,
  createPublicKey,
  randomBytes,
  verify as cryptoVerify,
  type JsonWebKey,
} from "node:crypto";
import { appUrl } from "../env";

export interface EntraConfig {
  clientId: string;
  tenantId: string;
  clientSecret: string;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOST = "https://login.microsoftonline.com";

export function entraConfig(): EntraConfig | null {
  const clientId = process.env.MS_CLIENT_ID?.trim();
  const tenantId = process.env.MS_TENANT_ID?.trim();
  const clientSecret = process.env.MS_CLIENT_SECRET?.trim();
  if (!clientId || !tenantId || !clientSecret) return null;
  if (!GUID.test(tenantId)) return null; // "common" and domain names are refused: the issuer must be one exact tenant
  return { clientId, tenantId, clientSecret };
}

export const redirectUri = () => `${appUrl()}/api/auth/callback/microsoft`;

const authorizeUrlBase = (t: string) => `${HOST}/${t}/oauth2/v2.0/authorize`;
const tokenUrl = (t: string) => `${HOST}/${t}/oauth2/v2.0/token`;
const jwksUrl = (t: string) => `${HOST}/${t}/discovery/v2.0/keys`;
const issuerOf = (t: string) => `${HOST}/${t}/v2.0`;

export class EntraError extends Error {
  constructor(public code: string) {
    super(code);
    this.name = "EntraError";
  }
}

const b64u = (b: Buffer) => b.toString("base64url");

export function newAuthRequest() {
  const verifier = b64u(randomBytes(48));
  return {
    state: b64u(randomBytes(24)),
    nonce: b64u(randomBytes(24)),
    verifier,
    challenge: b64u(createHash("sha256").update(verifier).digest()),
  };
}

export function buildAuthorizeUrl(
  cfg: EntraConfig,
  r: { state: string; nonce: string; challenge: string },
): string {
  const u = new URL(authorizeUrlBase(cfg.tenantId));
  u.search = new URLSearchParams({
    client_id: cfg.clientId,
    response_type: "code",
    redirect_uri: redirectUri(),
    response_mode: "query",
    scope: "openid profile email",
    state: r.state,
    nonce: r.nonce,
    code_challenge: r.challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return u.toString();
}

export async function exchangeCode(
  cfg: EntraConfig,
  code: string,
  verifier: string,
): Promise<string> {
  let res: Response;
  try {
    res = await fetch(tokenUrl(cfg.tenantId), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri(),
        code_verifier: verifier,
      }),
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new EntraError("token_endpoint_unreachable");
  }
  const body = (await res.json().catch(() => null)) as { id_token?: unknown } | null;
  if (!res.ok || !body || typeof body.id_token !== "string")
    throw new EntraError("token_exchange_failed");
  return body.id_token;
}

// ---- JWKS ----------------------------------------------------------------------------------------------------------------------------

interface Jwk extends JsonWebKey {
  kid?: string;
  use?: string;
}
const jwksCache = new Map<string, { at: number; keys: Jwk[] }>();
export const clearJwksCache = () => jwksCache.clear();

async function loadKeys(tenantId: string, force: boolean, now: number): Promise<Jwk[]> {
  const hit = jwksCache.get(tenantId);
  if (hit && !force && now - hit.at < 60 * 60 * 1000) return hit.keys;
  // an unknown kid may only force a refetch once a minute, so a forged token cannot make us hammer Microsoft
  if (hit && force && now - hit.at < 60 * 1000) return hit.keys;
  let res: Response;
  try {
    res = await fetch(jwksUrl(tenantId), {
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new EntraError("jwks_unreachable");
  }
  const body = (await res.json().catch(() => null)) as { keys?: Jwk[] } | null;
  if (!res.ok || !body || !Array.isArray(body.keys)) throw new EntraError("jwks_unavailable");
  jwksCache.set(tenantId, { at: now, keys: body.keys });
  return body.keys;
}

export interface IdClaims {
  iss: string;
  aud: string;
  exp: number;
  nbf?: number;
  iat?: number;
  nonce?: string;
  tid?: string;
  oid?: string;
  sub?: string;
  name?: string;
  email?: string;
  preferred_username?: string;
  upn?: string;
  email_verified?: boolean | string;
}

const SKEW_SECONDS = 120;

export async function verifyIdToken(
  cfg: EntraConfig,
  idToken: string,
  expectedNonce: string,
  now = Date.now(),
): Promise<IdClaims> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new EntraError("token_malformed");
  let header: { alg?: string; kid?: string };
  let claims: IdClaims;
  try {
    header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    throw new EntraError("token_malformed");
  }
  if (header.alg !== "RS256" || !header.kid) throw new EntraError("token_bad_algorithm");

  let keys = await loadKeys(cfg.tenantId, false, now);
  let jwk = keys.find((k) => k.kid === header.kid && (!k.use || k.use === "sig"));
  if (!jwk) {
    keys = await loadKeys(cfg.tenantId, true, now);
    jwk = keys.find((k) => k.kid === header.kid && (!k.use || k.use === "sig"));
  }
  if (!jwk) throw new EntraError("token_unknown_key");
  let ok = false;
  try {
    ok = cryptoVerify(
      "RSA-SHA256",
      Buffer.from(`${parts[0]}.${parts[1]}`),
      createPublicKey({ key: jwk, format: "jwk" }),
      Buffer.from(parts[2], "base64url"),
    );
  } catch {
    ok = false;
  }
  if (!ok) throw new EntraError("token_bad_signature");

  const nowS = Math.floor(now / 1000);
  if (claims.iss !== issuerOf(cfg.tenantId)) throw new EntraError("token_wrong_issuer");
  if (claims.tid !== cfg.tenantId) throw new EntraError("token_wrong_tenant");
  if (claims.aud !== cfg.clientId) throw new EntraError("token_wrong_audience");
  if (typeof claims.exp !== "number" || claims.exp + SKEW_SECONDS < nowS)
    throw new EntraError("token_expired");
  if (typeof claims.nbf === "number" && claims.nbf - SKEW_SECONDS > nowS)
    throw new EntraError("token_not_yet_valid");
  if (!claims.nonce || claims.nonce !== expectedNonce) throw new EntraError("token_bad_nonce");
  if (!claims.oid) throw new EntraError("token_no_subject");
  return claims;
}

/** The work email in the token, lower case. An explicit email_verified=false is refused. */
export function emailFromClaims(c: IdClaims): string | null {
  if (c.email_verified === false || c.email_verified === "false") return null;
  const e = (c.email || c.preferred_username || c.upn || "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

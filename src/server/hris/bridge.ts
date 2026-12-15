/**
 * Client for the HRIS bridge (GET /api/magnet/v1/{access,org,policies,health}).
 * Contract: plan section 4 and HRIS docs/MAGNET_BRIDGE.md. Auth header `Authorization: token <key>:<secret>`.
 * Safe by construction: the base URL must be https (or http on localhost), carries no credentials, redirects are never followed,
 * every call has a timeout and a few retries (network errors, timeouts, 429 and 5xx only), answers are validated with zod and
 * successful answers are cached for 5 minutes. All returned text is untrusted data. Secrets never appear in errors or logs.
 */
import { z } from "zod";

export type BridgeErrorCode =
  | "not_configured"
  | "bad_url"
  | "unauthorized"
  | "forbidden"
  | "rate_limited"
  | "timeout"
  | "unavailable"
  | "bad_response"
  | "rejected";

const FRIENDLY: Record<BridgeErrorCode, string> = {
  not_configured:
    "HRIS is not connected yet. Ask the Magnet admin to add the HRIS address and key.",
  bad_url:
    "The HRIS address is not valid. It must start with https:// (http is allowed only for localhost).",
  unauthorized:
    "HRIS did not accept the Magnet key. Ask the Magnet admin to check the key and secret.",
  forbidden:
    "HRIS says the Magnet service user is not allowed to do this. Ask HR to check its role.",
  rate_limited: "HRIS is busy right now. Try again in a minute.",
  timeout: "HRIS took too long to answer. Try again in a moment.",
  unavailable: "HRIS cannot be reached right now. Try again in a moment.",
  bad_response: "HRIS sent an answer Magnet could not understand.",
  rejected: "HRIS did not accept this request. Check the details and try again.",
};

export class BridgeError extends Error {
  constructor(
    public code: BridgeErrorCode,
    public status?: number,
    /** short text HRIS sent with a refusal; untrusted, shown to staff only */
    public detail?: string,
  ) {
    super(FRIENDLY[code]);
    this.name = "BridgeError";
  }
}

export interface BridgeConfig {
  baseUrl: string;
  key: string;
  secret: string;
  timeoutMs: number;
  retries: number;
  retryDelayMs: number;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function isPrivateIpLiteral(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
    const [a, b] = h.split(".").map(Number);
    return (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  if (h.includes(":")) return /^(::1|fe80:|fc|fd)/i.test(h) || h === "::";
  return false;
}

/** SSRF rules for the bridge address. Returns the clean origin or throws BridgeError(bad_url). */
export function safeBridgeOrigin(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new BridgeError("bad_url");
  }
  const local = LOCAL_HOSTS.has(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local))
    throw new BridgeError("bad_url");
  if (u.username || u.password) throw new BridgeError("bad_url");
  if (!local && isPrivateIpLiteral(u.hostname)) throw new BridgeError("bad_url");
  return u.origin;
}

export function bridgeConfigFromEnv(): BridgeConfig | null {
  const url = process.env.HRIS_URL?.trim();
  const key = process.env.HRIS_BRIDGE_KEY?.trim();
  const secret = process.env.HRIS_BRIDGE_SECRET?.trim();
  if (!url || !key || !secret) return null;
  return {
    baseUrl: url,
    key,
    secret,
    timeoutMs: Number(process.env.HRIS_BRIDGE_TIMEOUT_MS) || 5000,
    retries:
      process.env.HRIS_BRIDGE_RETRIES !== undefined ? Number(process.env.HRIS_BRIDGE_RETRIES) : 2,
    retryDelayMs: Number(process.env.HRIS_BRIDGE_RETRY_DELAY_MS) || 300,
  };
}

export const bridgeConfigured = () => bridgeConfigFromEnv() !== null;

// ---- answer shapes -------------------------------------------------------------------------------------------------------------------

const rec = z.record(z.string(), z.unknown());
export const accessSchema = z.object({
  found: z.boolean(),
  email: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  roles: z.array(z.string()).default([]),
  department: z.string().nullable().optional(),
  employee: z.string().nullable().optional(),
  reports_to: z.string().nullable().optional(),
  reports_to_email: z.string().nullable().optional(),
});
export type BridgeAccess = z.infer<typeof accessSchema>;

export const orgSchema = z.object({
  companies: z.array(rec).default([]),
  departments: z.array(rec).default([]),
  designations: z.array(rec).default([]),
  grades: z.array(rec).default([]),
  branches: z.array(rec).default([]),
  staffing_plans: z.array(rec).default([]),
});
export type BridgeOrg = z.infer<typeof orgSchema>;

export const policiesSchema = z.object({
  q: z.string().nullable().optional(),
  total_matches: z.number().optional(),
  policies: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        category: z.string().optional().default(""),
        version: z.string().optional().default(""),
        effective_date: z.string().nullable().optional(),
        summary: z.string().optional().default(""),
        headings: z.array(z.string()).optional().default([]),
        excerpt: z.string().optional().default(""),
      }),
    )
    .default([]),
});
export type BridgePolicies = z.infer<typeof policiesSchema>;

export const healthSchema = z.object({
  status: z.string(),
  bridge_version: z.union([z.string(), z.number()]).optional(),
  service_user: z.string().nullable().optional(),
});
export type BridgeHealth = z.infer<typeof healthSchema>;

// ---- transport -----------------------------------------------------------------------------------------------------------------------

const CACHE_MS = 5 * 60 * 1000;
const cache = new Map<string, { at: number; value: unknown }>();

export function clearBridgeCache() {
  cache.clear();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface RequestOpts {
  cache: boolean;
  config?: BridgeConfig;
  now?: number;
  /** POST with a JSON body and a required Idempotency-Key (the same key always means the same record in HRIS) */
  post?: { body: unknown; idempotencyKey: string };
}

async function request<T>(
  path: string,
  query: Record<string, string>,
  schema: z.ZodType<T>,
  opts: RequestOpts = { cache: true },
): Promise<T> {
  const cfg = opts.config ?? bridgeConfigFromEnv();
  if (!cfg) throw new BridgeError("not_configured");
  const origin = safeBridgeOrigin(cfg.baseUrl);
  const url = new URL(`/api/magnet/v1/${path}`, origin);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  const cacheKey = `${origin}|${cfg.key}|${url.pathname}${url.search}`;
  const now = opts.now ?? Date.now();
  if (opts.cache && !opts.post) {
    const hit = cache.get(cacheKey);
    if (hit && now - hit.at < CACHE_MS) return hit.value as T;
  }

  let lastError: BridgeError = new BridgeError("unavailable");
  for (let attempt = 0; attempt <= cfg.retries; attempt++) {
    if (attempt > 0) await sleep(cfg.retryDelayMs * 2 ** (attempt - 1));
    try {
      const res = await fetch(url, {
        method: opts.post ? "POST" : "GET",
        redirect: "manual",
        headers: {
          authorization: `token ${cfg.key}:${cfg.secret}`,
          accept: "application/json",
          ...(opts.post
            ? {
                "content-type": "application/json",
                "idempotency-key": opts.post.idempotencyKey,
              }
            : {}),
        },
        body: opts.post ? JSON.stringify(opts.post.body) : undefined,
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });
      if (res.status === 401) throw new BridgeError("unauthorized", 401); // not retried
      if (res.status === 403) throw new BridgeError("forbidden", 403);
      if (res.status === 429) {
        lastError = new BridgeError("rate_limited", 429);
        continue;
      }
      if (res.status >= 500) {
        lastError = new BridgeError("unavailable", res.status);
        continue;
      }
      if (!res.ok) {
        // includes redirects and other 4xx: not retried. A refusal of a write carries a short reason for the staff member.
        if (opts.post && res.status >= 400 && res.status < 500) {
          const b = (await res.json().catch(() => null)) as { error?: unknown } | null;
          const why = typeof b?.error === "string" ? b.error.slice(0, 200) : undefined;
          throw new BridgeError("rejected", res.status, why);
        }
        throw new BridgeError("bad_response", res.status);
      }
      const body = (await res.json().catch(() => null)) as { data?: unknown } | null;
      const parsed = schema.safeParse(body?.data);
      if (!parsed.success) throw new BridgeError("bad_response", res.status);
      if (opts.cache) cache.set(cacheKey, { at: now, value: parsed.data });
      return parsed.data;
    } catch (e) {
      if (e instanceof BridgeError) {
        if (
          e.code === "unauthorized" ||
          e.code === "forbidden" ||
          e.code === "bad_response" ||
          e.code === "rejected"
        )
          throw e;
        lastError = e;
        continue;
      }
      const name = (e as { name?: string }).name;
      lastError = new BridgeError(
        name === "TimeoutError" || name === "AbortError" ? "timeout" : "unavailable",
      );
    }
  }
  throw lastError;
}

// ---- writes (Phase 4). Contract: docs/OFFERS.md "Bridge contract". Every POST carries an Idempotency-Key. ---------------------------------

export const applicantsResult = z.object({
  job_opening: z.string(),
  job_applicant: z.string(),
  created: z.boolean().optional(),
});
export type BridgeApplicantsResult = z.infer<typeof applicantsResult>;

export const offersResult = z.object({
  job_offer: z.string(),
  signature_request: z.string().nullable().optional(),
  signing_url: z.string().nullable().optional(),
  status: z.string(),
  created: z.boolean().optional(),
});
export type BridgeOffersResult = z.infer<typeof offersResult>;

export const onboardingResult = z.object({
  onboarding: z.string(),
  employee: z.string().nullable().optional(),
  status: z.string(),
  created: z.boolean().optional(),
});
export type BridgeOnboardingResult = z.infer<typeof onboardingResult>;

/** Proposed read used only as a safety net when a webhook is lost (docs/OFFERS.md). A 404 means the bridge does not have it yet. */
export const offerStatusResult = z.object({
  job_offer: z.string(),
  signature_request: z.string().nullable().optional(),
  status: z.string(), // draft | sent | viewed | signed | declined | expired | voided
  signed_at: z.string().nullable().optional(),
  onboarding_status: z.string().nullable().optional(),
  employee: z.string().nullable().optional(),
});
export type BridgeOfferStatus = z.infer<typeof offerStatusResult>;

const write = <T>(path: string, body: unknown, key: string, schema: z.ZodType<T>) =>
  request(path, {}, schema, { cache: false, post: { body, idempotencyKey: key } });

export const bridge = {
  applicants: (body: unknown, key: string) => write("applicants", body, key, applicantsResult),
  offers: (body: unknown, key: string) => write("offers", body, key, offersResult),
  onboarding: (body: unknown, key: string) => write("onboarding", body, key, onboardingResult),
  offerStatus: (magnetOfferId: string) =>
    request("offers/status", { magnet_offer_id: magnetOfferId }, offerStatusResult, {
      cache: false,
    }),
  access: (email: string) => request("access", { email: email.trim().toLowerCase() }, accessSchema),
  org: () => request("org", {}, orgSchema),
  policies: (q: string, limit = 10) =>
    request(
      "policies",
      { q: q.slice(0, 80), limit: String(Math.min(Math.max(limit, 1), 20)) },
      policiesSchema,
    ),
  /** Never cached: used by "Test connection". */
  health: (config?: BridgeConfig) => request("health", {}, healthSchema, { cache: false, config }),
};

/** Stable id of "who the bridge is" for logs, never includes the secret. */
export function describeBridge(): { configured: boolean; url: string | null } {
  const c = bridgeConfigFromEnv();
  if (!c) return { configured: false, url: null };
  let url: string | null = null;
  try {
    url = safeBridgeOrigin(c.baseUrl);
  } catch {
    url = null;
  }
  return { configured: true, url };
}

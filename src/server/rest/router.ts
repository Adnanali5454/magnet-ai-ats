/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Public REST API under /api/v1. Routes are defined once with zod schemas; the same definitions drive validation and the OpenAPI file.
 * Auth: `Authorization: Bearer mgk_...`. Scopes: read (GET) and write. Rate limit per key, Idempotency-Key on POST, cursor pagination.
 */
import { z } from "zod";
import { getDb, type Db } from "../db/client";
import { log, requestIdFrom, withRequestId, errorFields, REQUEST_ID_HEADER } from "../log";
import { captureError } from "../monitoring/errors";
import { AtsError } from "../ats/ctx";
import { ApiError, errorBody, errors } from "./errors";
import {
  REDACTED_REPLAY,
  claimIdempotency,
  releaseIdempotent,
  saveIdempotent,
} from "./idempotency";
import { authenticateKey, bearerOf, type KeyAuth } from "./keys";
import type { RoleKey } from "@/lib/roles";
import { rateLimit } from "./limits";

export interface RouteContext<Q, B> {
  db: Db;
  auth: KeyAuth;
  query: Q;
  body: B;
  params: Record<string, string>;
  request: Request;
  requestId: string;
}
export interface RouteDef<Q = any, B = any> {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** relative to /api/v1, for example "/users/{id}" */
  path: string;
  operationId: string;
  summary: string;
  tag: string;
  scope: "read" | "write";
  query?: z.ZodType<Q>;
  body?: z.ZodType<B>;
  /** the JSON schema of `data` in the response */
  response: z.ZodType;
  /** true for list endpoints: documents `next_cursor` */
  list?: boolean;
  /** the response holds a one-time secret (magic link, token, key): an Idempotency-Key replay returns a redacted body, the secret is never stored */
  secretResponse?: boolean;
  handler(
    ctx: RouteContext<Q, B>,
  ): Promise<{ status?: number; data: unknown; next_cursor?: string | null }>;
}

const routes: RouteDef[] = [];
export function defineRoute<Q, B>(r: RouteDef<Q, B>) {
  if (routes.some((x) => x.method === r.method && x.path === r.path))
    throw new Error(`Duplicate route ${r.method} ${r.path}`);
  routes.push(r as RouteDef);
}
export const allRoutes = () => routes;

const compiled = () =>
  routes.map((r) => {
    const names: string[] = [];
    const re = new RegExp(
      "^" + r.path.replace(/\{(\w+)\}/g, (_m, n: string) => (names.push(n), "([^/]+)")) + "/?$",
    );
    return { r, re, names };
  });

const J = (status: number, body: unknown, requestId: string, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      [REQUEST_ID_HEADER]: requestId,
      ...extra,
    },
  });

export const API_PREFIX = "/api/v1";

/** The same routes for the web app: authenticated by the signed-in session cookie instead of an API key (mounted at /api/app). */
export async function handleAppApi(request: Request): Promise<Response> {
  const { currentUser, sameOrigin } = await import("../api/http");
  const user = await currentUser(request);
  if (!user)
    return J(
      401,
      errorBody(errors.unauthorized("Please sign in"), requestIdFrom(request)),
      requestIdFrom(request),
    );
  if (request.method !== "GET" && !sameOrigin(request))
    return J(
      403,
      errorBody(errors.forbidden("Request origin not allowed"), requestIdFrom(request)),
      requestIdFrom(request),
    );
  return handleApiV1(request, sessionAuth(user));
}

/** The API auth for a signed-in web session: one rate-limit bucket per person, all scopes. */
export function sessionAuth(user: {
  id: string;
  email: string;
  name: string;
  roles: RoleKey[];
  workspaceId: string;
}): KeyAuth {
  return {
    keyId: `session:${user.id}`,
    keyName: "web",
    workspaceId: user.workspaceId,
    scopes: ["read", "write"],
    rateLimitPerMin: 1200,
    user: { id: user.id, email: user.email, name: user.name, roles: user.roles },
  };
}

export async function handleApiV1(request: Request, session?: KeyAuth): Promise<Response> {
  await import("./routes");
  const requestId = requestIdFrom(request);
  return withRequestId(requestId, async () => {
    const started = Date.now();
    let res: Response;
    try {
      res = await dispatch(request, requestId, session);
    } catch (err) {
      const e =
        err instanceof AtsError
          ? new ApiError(err.status, err.code, err.message, err.details)
          : err;
      if (e instanceof ApiError)
        res = J(
          e.status,
          errorBody(e, requestId),
          requestId,
          e.status === 429 ? { "retry-after": "60" } : {},
        );
      else {
        log.error("api v1 unhandled error", errorFields(e));
        captureError(e, { requestId, path: new URL(request.url).pathname });
        res = J(
          500,
          errorBody(
            new ApiError(
              500,
              "internal_error",
              "Something went wrong. Quote the request id when you ask for help.",
            ),
            requestId,
          ),
          requestId,
        );
      }
    }
    log.info("api v1", {
      method: request.method,
      path: new URL(request.url).pathname,
      status: res.status,
      ms: Date.now() - started,
    });
    return res;
  });
}

async function dispatch(request: Request, requestId: string, session?: KeyAuth): Promise<Response> {
  const url = new URL(request.url);
  const rel = url.pathname.replace(/^\/api\/(v1|app)/, "") || "/";
  if (!session && rel === "/openapi.json" && request.method === "GET") {
    const { buildOpenApi } = await import("./openapi");
    return J(200, buildOpenApi(), requestId);
  }
  const db = getDb();
  const auth = session ?? (await authenticateKey(db, bearerOf(request)));
  if (!auth) throw errors.unauthorized();

  const rl = rateLimit(auth.keyId, auth.rateLimitPerMin);
  const rlHeaders = {
    "ratelimit-limit": String(auth.rateLimitPerMin),
    "ratelimit-remaining": String(rl.remaining),
    "ratelimit-reset": String(rl.resetSec),
  };
  if (!rl.ok) {
    const e = errors.tooMany(rl.resetSec);
    return J(429, errorBody(e, requestId), requestId, {
      ...rlHeaders,
      "retry-after": String(rl.resetSec),
    });
  }

  let match: { r: RouteDef; params: Record<string, string> } | null = null;
  let pathKnown = false;
  for (const c of compiled()) {
    const m = c.re.exec(rel);
    if (!m) continue;
    pathKnown = true;
    if (c.r.method !== request.method) continue;
    match = {
      r: c.r,
      params: Object.fromEntries(c.names.map((n, i) => [n, decodeURIComponent(m[i + 1])])),
    };
    break;
  }
  if (!match)
    throw pathKnown
      ? new ApiError(405, "method_not_allowed", "Method not allowed")
      : errors.notFound("No such endpoint");
  const { r, params } = match;
  if (!auth.scopes.includes(r.scope) && !(r.scope === "read" && auth.scopes.includes("write")))
    throw errors.forbidden(`This key needs the ${r.scope} scope`);

  const q = r.query
    ? r.query.safeParse(Object.fromEntries(url.searchParams))
    : { success: true as const, data: {} };
  if (!q.success) throw errors.invalid("Invalid query", q.error.issues);
  let bodyText = "";
  let body: unknown = undefined;
  if (r.body) {
    bodyText = await request.text();
    let parsed: unknown;
    try {
      parsed = bodyText ? JSON.parse(bodyText) : {};
    } catch {
      throw errors.invalid("Body must be JSON");
    }
    const b = r.body.safeParse(parsed);
    if (!b.success) throw errors.invalid("Invalid body", b.error.issues);
    body = b.data;
  }

  const idemKey =
    request.method === "POST" && !session ? request.headers.get("idempotency-key") : null;
  let idemRow: string | null = null;
  if (idemKey) {
    if (idemKey.length > 200) throw errors.invalid("Idempotency-Key is too long");
    const o = await claimIdempotency(db, auth.keyId, idemKey, request.method, rel, bodyText);
    if (o.kind === "replay")
      return new Response(o.body, {
        status: o.status,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "idempotent-replayed": "true",
          [REQUEST_ID_HEADER]: requestId,
          ...rlHeaders,
        },
      });
    if (o.kind === "conflict")
      throw errors.conflict(
        o.reason === "in_progress"
          ? "A request with this Idempotency-Key is still running"
          : "This Idempotency-Key was used with a different request",
      );
    idemRow = o.rowId;
  }
  try {
    const out = await r.handler({ db, auth, query: q.data, body, params, request, requestId });
    const status = out.status ?? 200;
    const text = JSON.stringify({
      data: out.data,
      ...(r.list ? { next_cursor: out.next_cursor ?? null } : {}),
      request_id: requestId,
    });
    if (idemRow)
      await saveIdempotent(
        db,
        idemRow,
        status,
        r.secretResponse
          ? JSON.stringify({
              data: { redacted: true, message: REDACTED_REPLAY },
              request_id: requestId,
            })
          : text,
      );
    return new Response(text, {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        [REQUEST_ID_HEADER]: requestId,
        ...rlHeaders,
      },
    });
  } catch (e) {
    if (idemRow) await releaseIdempotent(db, idemRow);
    throw e;
  }
}

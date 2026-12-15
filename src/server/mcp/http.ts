/**
 * /mcp: stateless Streamable HTTP. Bearer credentials only (API keys from Settings > Developer), never cookies.
 * OAuth 2.1 with dynamic client registration arrives in a later phase; /.well-known/oauth-protected-resource is a stub that says so.
 * Pattern adapted from HRIS.
 */
import { createMcpHandler } from "@modelcontextprotocol/server";
import { getDb } from "../db/client";
import { appUrl } from "../env";
import { log, requestIdFrom, withRequestId } from "../log";
import { authenticateKey, bearerOf, type KeyAuth } from "../rest/keys";
import { rateLimit } from "../rest/limits";
import { buildServer } from "./server";
import { MCP_SCOPES } from "./registry";

const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, GET, DELETE, OPTIONS",
  "access-control-allow-headers":
    "authorization, content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id",
  "access-control-expose-headers": "www-authenticate, mcp-session-id",
  "access-control-max-age": "600",
};
const withCors = (res: Response) => {
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) h.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
};
const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });

export const prmUrl = () => `${appUrl()}/.well-known/oauth-protected-resource/mcp`;
export function protectedResourceMetadata() {
  return {
    resource: `${appUrl()}/mcp`,
    authorization_servers: [],
    scopes_supported: [...MCP_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "Magnet",
  };
}

function unauthorized(message: string): Response {
  return jsonResponse({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }, 401, {
    "www-authenticate": `Bearer resource_metadata="${prmUrl()}", scope="${MCP_SCOPES.join(" ")}"`,
  });
}

const handler = createMcpHandler(
  async (ctx) => {
    const x = ctx.authInfo?.extra as { auth?: KeyAuth; requestId?: string } | undefined;
    if (!x?.auth) throw new Error("MCP request without authentication");
    return buildServer(x.auth, x.requestId);
  },
  {
    legacy: "stateless",
    onerror: (e) => log.error("mcp error", { error: String((e as Error)?.message ?? e) }),
  },
);

const SSE = "text/event-stream";
function lastSseJson(raw: string): string | null {
  let last: string | null = null;
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trimStart())
      .join("\n");
    if (data) last = data;
  }
  return last;
}

export async function handleMcpRequest(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const requestId = requestIdFrom(request);
  return withRequestId(requestId, async () => {
    const auth = await authenticateKey(getDb(), bearerOf(request));
    if (!auth)
      return withCors(
        unauthorized(
          "Send an API key as a Bearer token. Create one in Magnet under Settings > Developer.",
        ),
      );
    const rl = rateLimit(`mcp:${auth.keyId}`, auth.rateLimitPerMin * 5);
    if (!rl.ok)
      return withCors(
        jsonResponse(
          { jsonrpc: "2.0", error: { code: -32000, message: "Too many requests" }, id: null },
          429,
          { "retry-after": String(rl.resetSec) },
        ),
      );
    let req = request,
      wantsJson = false;
    if (request.method === "POST") {
      const accept = (request.headers.get("accept") ?? "").toLowerCase();
      if (!(accept.includes(SSE) && accept.includes("application/json"))) {
        const headers = new Headers(request.headers);
        headers.set("accept", `application/json, ${SSE}`);
        req = new Request(request.url, { method: "POST", headers, body: await request.text() });
        wantsJson = !accept.includes(SSE);
      }
    }
    const res = await handler.fetch(req, {
      authInfo: {
        token: "",
        clientId: auth.keyId,
        scopes: auth.scopes,
        extra: { auth, requestId },
      },
    });
    if (wantsJson && (res.headers.get("content-type") ?? "").includes(SSE)) {
      const json = lastSseJson(await res.text());
      if (json !== null) {
        const h = new Headers(res.headers);
        h.set("content-type", "application/json");
        h.delete("content-length");
        return withCors(new Response(json, { status: res.status, headers: h }));
      }
    }
    return withCors(res);
  });
}

export function handleProtectedResource(): Response {
  return jsonResponse(protectedResourceMetadata(), 200, {
    "access-control-allow-origin": "*",
    "cache-control": "public, max-age=300",
  });
}

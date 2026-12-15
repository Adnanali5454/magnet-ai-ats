/* eslint-disable @typescript-eslint/no-explicit-any */
/** REST (key and web session) and MCP callers for Phase 4 tests. */
import type { TestDb } from "./setup-test-db";
import type { Actor } from "../../src/server/ats/ctx";
import { cookieFor } from "./as-user";
import { handleApiV1, handleAppApi } from "../../src/server/rest/router";
import { handleMcpRequest } from "../../src/server/mcp/http";
import { createApiKey } from "../../src/server/rest/keys";
import { resetRateLimits } from "../../src/server/rest/limits";
import { PEOPLE } from "../ats/_kit";

export const ORIGIN = "http://localhost:4100";
let rpc = 0;

export async function makeKeys(t: TestDb, P: Record<string, Actor>, extra: string[] = []) {
  const keys: Record<string, string> = {};
  for (const k of Object.keys(PEOPLE).concat(extra))
    if (P[k])
      keys[k] = (
        await createApiKey(
          t.db,
          t.workspaceId,
          { userId: P[k].userId!, label: k },
          { name: k, scopes: ["read", "write"], rateLimitPerMin: 100000 },
        )
      ).plaintext;
  keys.readonly = (
    await createApiKey(
      t.db,
      t.workspaceId,
      { userId: P.recruiter.userId!, label: "ro" },
      { name: "ro", scopes: ["read"], rateLimitPerMin: 100000 },
    )
  ).plaintext;
  return keys;
}

export async function v1(
  key: string,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  resetRateLimits();
  const res = await handleApiV1(
    new Request(`${ORIGIN}/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, body: (await res.json()) as any };
}

/** The signed-in web app (cookie session) for one of the test people. */
export async function web(
  who: keyof typeof PEOPLE,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  resetRateLimits();
  const p = PEOPLE[who];
  const cookie = await cookieFor(p.email, p.role);
  const res = await handleAppApi(
    new Request(`${ORIGIN}/api/app${path}`, {
      method,
      headers: { cookie, "content-type": "application/json", origin: ORIGIN, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, body: (await res.json()) as any };
}

async function rpcCall(key: string, method: string, params?: unknown) {
  resetRateLimits();
  const res = await handleMcpRequest(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpc, method, params }),
    }),
  );
  const text = await res.text();
  return JSON.parse(
    text.includes("data:")
      ? text
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5))
          .pop()!
      : text,
  );
}
export async function mcp(key: string, name: string, args: unknown = {}) {
  const b = await rpcCall(key, "tools/call", { name, arguments: args });
  const raw = b.result?.content?.[0]?.text;
  let data: any = raw;
  try {
    data = JSON.parse(raw);
  } catch {
    /* plain text error */
  }
  return { isError: !!b.result?.isError || !!b.error, data };
}
export async function mcpTools(key: string): Promise<string[]> {
  const b = await rpcCall(key, "tools/list");
  return (b.result?.tools ?? []).map((x: any) => x.name);
}

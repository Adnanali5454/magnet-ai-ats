/* eslint-disable @typescript-eslint/no-explicit-any */
/** Helpers for interview tests: actors, API keys, a job with applicants, REST/MCP callers. */
import { handleApiV1 } from "../../src/server/rest/router";
import { handleMcpRequest } from "../../src/server/mcp/http";
import { createApiKey } from "../../src/server/rest/keys";
import { resetRateLimits } from "../../src/server/rest/limits";
import type { Actor } from "../../src/server/ats/ctx";
import type { TestDb } from "../helpers/setup-test-db";

export async function makeKeys(t: TestDb, P: Record<string, Actor>, who: string[]) {
  const keys: Record<string, string> = {};
  for (const k of who)
    keys[k] = (
      await createApiKey(
        t.db,
        t.workspaceId,
        { userId: P[k].userId!, label: k },
        { name: k, scopes: ["read", "write"], rateLimitPerMin: 100000 },
      )
    ).plaintext;
  return keys;
}

export const v1 = async (key: string, method: string, path: string, body?: unknown) => {
  resetRateLimits();
  const res = await handleApiV1(
    new Request(`http://localhost:4100/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, body: (await res.json()) as any };
};

let rpc = 0;
const safe = (s: string) => {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};
export const mcp = async (key: string, name: string, args: unknown = {}) => {
  resetRateLimits();
  const res = await handleMcpRequest(
    new Request("http://localhost:4100/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++rpc,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
  );
  const text = await res.text();
  const b = JSON.parse(
    text.includes("data:")
      ? text
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5))
          .pop()!
      : text,
  );
  return {
    isError: !!b.result?.isError,
    data: b.result?.content?.[0]?.text ? safe(b.result.content[0].text) : null,
  };
};

/** The token inside a schedule link. */
export const tokenOf = (link: string) => link.split("/schedule/")[1];

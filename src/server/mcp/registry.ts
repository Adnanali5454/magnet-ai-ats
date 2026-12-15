/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * MCP tool registry. Every tool runs as the person behind the API key, with their roles (checked inside the tool).
 * Scopes: magnet:read tools are listed for every key; magnet:write tools only for keys with the write scope.
 * Rule (plan 8.4): write tools take `dry_run` (default true) and describe themselves; docs live in docs/mcp-tools/<group>.md.
 */
import type { z } from "zod";
import type { Db } from "../db/client";
import type { KeyAuth } from "../rest/keys";

export const SCOPE_READ = "magnet:read";
export const SCOPE_WRITE = "magnet:write";
export const MCP_SCOPES = [SCOPE_READ, SCOPE_WRITE] as const;

export interface ToolContext {
  db: Db;
  auth: KeyAuth;
  requestId?: string;
}
export interface McpToolDef<I = any> {
  /** area_verb, snake_case ASCII */
  name: string;
  title?: string;
  description: string;
  group: string;
  input?: z.ZodObject<z.ZodRawShape>;
  scope: typeof SCOPE_READ | typeof SCOPE_WRITE;
  readOnly?: boolean;
  run(args: I, ctx: ToolContext): Promise<unknown>;
}

const tools = new Map<string, McpToolDef>();
export function registerMcpTool<I>(def: McpToolDef<I>) {
  if (!/^[a-z][a-z0-9_]{1,63}$/.test(def.name))
    throw new Error(`MCP tool names must be snake_case ASCII (got "${def.name}")`);
  tools.set(def.name, def as McpToolDef);
}
export const listStaticTools = () => [...tools.values()];

export function scopesOf(auth: Pick<KeyAuth, "scopes">): string[] {
  return auth.scopes.includes("write") ? [SCOPE_READ, SCOPE_WRITE] : [SCOPE_READ];
}
export function toolsFor(scopes: string[]): McpToolDef[] {
  return listStaticTools()
    .filter((t) => t.scope === SCOPE_READ || scopes.includes(SCOPE_WRITE))
    .sort((a, b) => a.name.localeCompare(b.name));
}

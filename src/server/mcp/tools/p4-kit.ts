/* eslint-disable @typescript-eslint/no-explicit-any */
/** Helper for Phase 4 MCP tools: read tools and write tools (dry_run defaults to true) that run as the person behind the key. */
import { z } from "zod";
import { actorFromAuth } from "../../ats/actor";
import type { Actor } from "../../ats/ctx";
import { registerMcpTool, SCOPE_READ, SCOPE_WRITE, type ToolContext } from "../registry";

const dry_run = z
  .boolean()
  .default(true)
  .describe("true (default) only shows what would happen; set false to do it");
export const uuid = z.string().uuid();

export function mcpGroup(group: string) {
  function read<S extends z.ZodRawShape>(d: {
    name: string;
    title: string;
    description: string;
    shape?: S;
    run(a: Actor, args: z.infer<z.ZodObject<S>>): Promise<unknown>;
  }) {
    registerMcpTool({
      name: d.name,
      group,
      title: d.title,
      description: d.description,
      scope: SCOPE_READ,
      readOnly: true,
      input: d.shape ? z.object(d.shape) : undefined,
      run: (args: any, ctx: ToolContext) =>
        d.run(actorFromAuth(ctx.db, ctx.auth, "mcp"), args ?? {}),
    });
  }
  function write<S extends z.ZodRawShape>(d: {
    name: string;
    title: string;
    description: string;
    shape?: S;
    run(a: Actor, args: z.infer<z.ZodObject<S>>, dryRun: boolean): Promise<unknown>;
  }) {
    registerMcpTool({
      name: d.name,
      group,
      title: d.title,
      description: `${d.description} Changes data: dry_run defaults to true.`,
      scope: SCOPE_WRITE,
      input: z.object({ ...(d.shape ?? ({} as S)), dry_run } as any),
      async run(args: any, ctx: ToolContext) {
        const a = actorFromAuth(ctx.db, ctx.auth, "mcp");
        const { dry_run: dr, ...rest } = args;
        return d.run(a, rest, dr !== false);
      },
    });
  }
  return { read, write };
}

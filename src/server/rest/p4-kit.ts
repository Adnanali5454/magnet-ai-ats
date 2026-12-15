/* eslint-disable @typescript-eslint/no-explicit-any */
/** Shared route helper for Phase 4 resources: builds the acting person, tells a signed-in web session from an API key, wraps results. */
import { z } from "zod";
import { actorFromAuth } from "../ats/actor";
import type { Actor } from "../ats/ctx";
import { clientIp } from "../api/http";
import { defineRoute, type RouteContext } from "./router";

export const Obj = z.record(z.string(), z.unknown());
/** true for the signed-in web app, false for an API key or an MCP connection: approving, sending and handing off need the first. */
export const isSession = (ctx: RouteContext<any, any>) => ctx.auth.keyId.startsWith("session");
export const actorOf = (ctx: RouteContext<any, any>): Actor =>
  actorFromAuth(
    ctx.db,
    ctx.auth,
    isSession(ctx) ? "web" : "api",
    clientIp(ctx.request) ?? undefined,
  );
type Def = Parameters<typeof defineRoute>[0];
export const created = (data: unknown) => ({ __created: true, data });
export const dry = z.object({ dry_run: z.boolean().default(false) });
export const dryBody = dry.default({ dry_run: false });

export function routeIn(tag: string) {
  return (
    d: Omit<Def, "handler" | "response" | "tag"> & {
      response?: z.ZodType;
      handler: (a: Actor, ctx: RouteContext<any, any>) => Promise<any>;
    },
  ) =>
    defineRoute({
      ...d,
      tag,
      response: d.response ?? Obj,
      async handler(ctx) {
        const out = await d.handler(actorOf(ctx), ctx);
        if (out && typeof out === "object" && "__created" in out)
          return { status: 201, data: out.data };
        return { data: out };
      },
    } as Def);
}

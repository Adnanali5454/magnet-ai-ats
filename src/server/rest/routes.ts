/* eslint-disable @typescript-eslint/no-explicit-any */
/** Public API resources available now: whoami, workspaces, users (read). Later phases add their own files and import them here. */
import { and, asc, eq, gt } from "drizzle-orm";
import { z } from "zod";
import { users, userRoles, roles, workspaces } from "../db/schema";
import { defineRoute } from "./router";
import { decodeCursor, toPage } from "./limits";
import { errors } from "./errors";

const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(200).optional(),
});

const UserOut = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  active: z.boolean(),
  roles: z.array(z.string()),
});
const WorkspaceOut = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  kind: z.string(),
});

defineRoute({
  method: "GET",
  path: "/whoami",
  operationId: "whoami",
  summary: "Who this API key is and what it may do",
  tag: "Account",
  scope: "read",
  response: z.object({
    key: z.object({
      id: z.string(),
      name: z.string(),
      scopes: z.array(z.string()),
      rate_limit_per_min: z.number(),
    }),
    user: UserOut.pick({ id: true, email: true, name: true, roles: true }).nullable(),
    workspace_id: z.string(),
  }),
  async handler({ auth }) {
    return {
      data: {
        key: {
          id: auth.keyId,
          name: auth.keyName,
          scopes: auth.scopes,
          rate_limit_per_min: auth.rateLimitPerMin,
        },
        user: auth.user,
        workspace_id: auth.workspaceId,
      },
    };
  },
});

defineRoute({
  method: "GET",
  path: "/workspaces",
  operationId: "listWorkspaces",
  summary: "Workspaces this key can see",
  tag: "Workspaces",
  scope: "read",
  list: true,
  query: pageQuery,
  response: z.array(WorkspaceOut),
  async handler({ db, auth, query }) {
    const after = decodeCursor(query.cursor);
    const rows = await db
      .select()
      .from(workspaces)
      .where(and(eq(workspaces.id, auth.workspaceId), after ? gt(workspaces.id, after) : undefined))
      .orderBy(asc(workspaces.id))
      .limit(query.limit + 1);
    const p = toPage(rows, query.limit);
    return {
      data: p.data.map((w) => ({ id: w.id, slug: w.slug, name: w.name, kind: w.kind })),
      next_cursor: p.next_cursor,
    };
  },
});

async function rolesFor(db: any, workspaceId: string, ids: string[]) {
  const map = new Map<string, string[]>();
  if (!ids.length) return map;
  const rows = await db
    .select({ userId: userRoles.userId, key: roles.key })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(userRoles.workspaceId, workspaceId));
  for (const r of rows as { userId: string; key: string }[])
    if (ids.includes(r.userId)) map.set(r.userId, [...(map.get(r.userId) ?? []), r.key]);
  return map;
}

defineRoute({
  method: "GET",
  path: "/users",
  operationId: "listUsers",
  summary: "Staff users",
  tag: "Users",
  scope: "read",
  list: true,
  query: pageQuery,
  response: z.array(UserOut),
  async handler({ db, auth, query }) {
    const after = decodeCursor(query.cursor);
    const rows = await db
      .select()
      .from(users)
      .where(after ? gt(users.id, after) : undefined)
      .orderBy(asc(users.id))
      .limit(query.limit + 1);
    const p = toPage(rows, query.limit);
    const rm = await rolesFor(
      db,
      auth.workspaceId,
      p.data.map((u) => u.id),
    );
    return {
      data: p.data.map((u) => ({
        id: u.id,
        email: u.email,
        name: u.name,
        active: u.active,
        roles: rm.get(u.id) ?? [],
      })),
      next_cursor: p.next_cursor,
    };
  },
});

defineRoute({
  method: "GET",
  path: "/users/{id}",
  operationId: "getUser",
  summary: "One staff user",
  tag: "Users",
  scope: "read",
  response: UserOut,
  async handler({ db, auth, params }) {
    if (!/^[0-9a-f-]{36}$/.test(params.id)) throw errors.notFound("No such user");
    const [u] = await db.select().from(users).where(eq(users.id, params.id));
    if (!u) throw errors.notFound("No such user");
    const rm = await rolesFor(db, auth.workspaceId, [u.id]);
    return {
      data: { id: u.id, email: u.email, name: u.name, active: u.active, roles: rm.get(u.id) ?? [] },
    };
  },
});
import "./routes-ats";
import "./routes-intake";
import "./routes-careers";
import "./routes-screening";
import "./routes-search";
import "./routes-assessments";
import "./routes-interviews";
import "./routes-transcripts";
import "./routes-offers";
import "./routes-verification";
import "./routes-referrals";
import "./routes-forms";
import "./routes-capture";
import "./routes-comms";
import "./routes-campus";

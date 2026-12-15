/** Copies the HRIS org structure (bridge /org) into org_cache so Magnet can read departments, designations and so on without calling HRIS each time. */
import { eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { orgCache } from "../db/schema";
import { bridge, clearBridgeCache } from "./bridge";

export const ORG_KINDS = [
  "companies",
  "departments",
  "designations",
  "grades",
  "branches",
  "staffing_plans",
] as const;
export type OrgKind = (typeof ORG_KINDS)[number];

export async function refreshOrgCache(db: Db, workspaceId: string, now = new Date()) {
  clearBridgeCache(); // an explicit refresh always asks HRIS
  const org = await bridge.org();
  for (const kind of ORG_KINDS) {
    await db
      .insert(orgCache)
      .values({ workspaceId, kind, data: org[kind], fetchedAt: now })
      .onConflictDoUpdate({
        target: [orgCache.workspaceId, orgCache.kind],
        set: { data: org[kind], fetchedAt: now },
      });
  }
  return Object.fromEntries(ORG_KINDS.map((k) => [k, org[k].length])) as Record<OrgKind, number>;
}

export async function getOrgCache<T = Record<string, unknown>>(
  db: Db,
  workspaceId: string,
  kind: OrgKind,
) {
  const rows = await db.select().from(orgCache).where(eq(orgCache.workspaceId, workspaceId));
  const hit = rows.find((r) => r.kind === kind);
  return hit ? { items: hit.data as T[], fetchedAt: hit.fetchedAt } : null;
}

export async function orgCacheSummary(db: Db, workspaceId: string) {
  const rows = await db.select().from(orgCache).where(eq(orgCache.workspaceId, workspaceId));
  return rows.map((r) => ({
    kind: r.kind,
    count: (r.data as unknown[]).length,
    fetchedAt: r.fetchedAt,
  }));
}

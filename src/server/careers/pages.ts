/** Careers page (Puck JSON): one live published version, one working draft, older versions kept for rollback. */
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { careersPageVersions } from "../db/schema";
import { audit, E, fire, need, type Actor } from "../ats/ctx";
import { DEFAULT_PAGE, sanitizePageData, type PageData } from "@/lib/careers-page";

const KEY = "home";
type Row = typeof careersPageVersions.$inferSelect;
const summary = (r: Row) => ({
  id: r.id,
  version: r.version,
  status: r.status,
  note: r.note,
  blocks: ((r.data as PageData)?.content ?? []).length,
  created_at: r.createdAt,
  published_at: r.publishedAt,
});

/** What visitors see. Falls back to the starter page until someone publishes. */
export async function publishedPage(db: Db, workspaceId: string): Promise<PageData> {
  const [r] = await db
    .select()
    .from(careersPageVersions)
    .where(
      and(
        eq(careersPageVersions.workspaceId, workspaceId),
        eq(careersPageVersions.pageKey, KEY),
        eq(careersPageVersions.status, "published"),
      ),
    );
  return r ? sanitizePageData(r.data) : DEFAULT_PAGE;
}

async function latest(db: Db, workspaceId: string, status?: string) {
  const [r] = await db
    .select()
    .from(careersPageVersions)
    .where(
      and(
        eq(careersPageVersions.workspaceId, workspaceId),
        eq(careersPageVersions.pageKey, KEY),
        status ? eq(careersPageVersions.status, status) : undefined,
      ),
    )
    .orderBy(desc(careersPageVersions.version))
    .limit(1);
  return r;
}

export async function getPages(actor: Actor) {
  need(actor, "careers.manage");
  const draft = await latest(actor.db, actor.workspaceId, "draft");
  const live = await latest(actor.db, actor.workspaceId, "published");
  const versions = await actor.db
    .select()
    .from(careersPageVersions)
    .where(
      and(
        eq(careersPageVersions.workspaceId, actor.workspaceId),
        eq(careersPageVersions.pageKey, KEY),
      ),
    )
    .orderBy(desc(careersPageVersions.version))
    .limit(50);
  return {
    page_key: KEY,
    draft: draft ? { ...summary(draft), data: sanitizePageData(draft.data) } : null,
    published: live ? { ...summary(live), data: sanitizePageData(live.data) } : null,
    working_data: sanitizePageData((draft ?? live)?.data ?? DEFAULT_PAGE),
    has_unpublished_changes: !!draft,
    versions: versions.map(summary),
  };
}

export const SaveDraftInput = z.object({
  data: z.unknown(),
  note: z.string().max(200).optional(),
  dry_run: z.boolean().optional(),
});

export async function saveDraft(actor: Actor, input: z.infer<typeof SaveDraftInput>) {
  need(actor, "careers.manage");
  const data = sanitizePageData(input.data);
  if (input.dry_run) return { dry_run: true, would: "save the draft", blocks: data.content.length };
  const out = await actor.db.transaction(async (tx) => {
    const db = tx as unknown as Db;
    await db.execute(
      sql`select pg_advisory_xact_lock(hashtext(${"careers_page:" + actor.workspaceId}))`,
    );
    const draft = await latest(db, actor.workspaceId, "draft");
    if (draft) {
      const [r] = await db
        .update(careersPageVersions)
        .set({ data, note: input.note ?? draft.note, createdBy: actor.userId })
        .where(eq(careersPageVersions.id, draft.id))
        .returning();
      return r;
    }
    const last = await latest(db, actor.workspaceId);
    const [r] = await db
      .insert(careersPageVersions)
      .values({
        workspaceId: actor.workspaceId,
        pageKey: KEY,
        version: (last?.version ?? 0) + 1,
        status: "draft",
        data,
        note: input.note ?? null,
        createdBy: actor.userId,
      })
      .returning();
    return r;
  });
  await audit(actor, "careers.page_draft_saved", "careers_page", out.id, undefined, {
    version: out.version,
    blocks: data.content.length,
  });
  return { ...summary(out), dry_run: false };
}

/** Publish the working draft (or copy an older version forward and publish it: rollback). Magnet Admin and Recruiter only. */
export async function publishPage(
  actor: Actor,
  opts: { versionId?: string; dry_run?: boolean } = {},
) {
  need(actor, "careers.manage");
  const db = actor.db;
  let src: Row | undefined;
  if (opts.versionId) {
    [src] = await db
      .select()
      .from(careersPageVersions)
      .where(
        and(
          eq(careersPageVersions.id, opts.versionId),
          eq(careersPageVersions.workspaceId, actor.workspaceId),
        ),
      );
    if (!src) throw E.notFound("No such page version");
  } else {
    src = await latest(db, actor.workspaceId, "draft");
    if (!src) throw E.conflict("There is no draft to publish");
  }
  if (opts.dry_run)
    return {
      dry_run: true,
      would: `publish version ${src.version}`,
      blocks: ((src.data as PageData).content ?? []).length,
    };
  const out = await db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    await t.execute(
      sql`select pg_advisory_xact_lock(hashtext(${"careers_page:" + actor.workspaceId}))`,
    );
    await t
      .update(careersPageVersions)
      .set({ status: "archived" })
      .where(
        and(
          eq(careersPageVersions.workspaceId, actor.workspaceId),
          eq(careersPageVersions.pageKey, KEY),
          eq(careersPageVersions.status, "published"),
        ),
      );
    if (opts.versionId && src!.status !== "draft") {
      const last = await latest(t, actor.workspaceId);
      const [r] = await t
        .insert(careersPageVersions)
        .values({
          workspaceId: actor.workspaceId,
          pageKey: KEY,
          version: (last?.version ?? 0) + 1,
          status: "published",
          data: sanitizePageData(src!.data),
          note: `Rollback to version ${src!.version}`,
          createdBy: actor.userId,
          publishedBy: actor.userId,
          publishedAt: new Date(),
        })
        .returning();
      return r;
    }
    const [r] = await t
      .update(careersPageVersions)
      .set({
        status: "published",
        data: sanitizePageData(src!.data),
        publishedBy: actor.userId,
        publishedAt: new Date(),
      })
      .where(eq(careersPageVersions.id, src!.id))
      .returning();
    return r;
  });
  await audit(actor, "careers.page_published", "careers_page", out.id, undefined, {
    version: out.version,
  });
  await fire(actor, "careers.page_published", { version: out.version });
  return { ...summary(out), dry_run: false };
}

export async function discardDraft(actor: Actor, dry_run = false) {
  need(actor, "careers.manage");
  const d = await latest(actor.db, actor.workspaceId, "draft");
  if (!d) return { dry_run, discarded: false };
  if (dry_run) return { dry_run: true, would: `discard draft version ${d.version}` };
  await actor.db.delete(careersPageVersions).where(eq(careersPageVersions.id, d.id));
  await audit(actor, "careers.page_draft_discarded", "careers_page", d.id);
  return { dry_run: false, discarded: true };
}

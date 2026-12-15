/** Search jobs: embed one candidate when a profile changes, and a sweep that embeds everyone still missing or out of date. */
import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import { getDb } from "../../db/client";
import { candidates } from "../../db/schema";
import { backfill, embedCandidates } from "../../search/embed";
import { chatPurge } from "../../chat/store";
import { defineJob } from "../registry";

export const searchEmbedCandidate = defineJob({
  name: "search.embed_candidate",
  label: "Embed a candidate",
  description:
    "Creates the search vector for one candidate after their profile was created or changed, so they can be found by meaning.",
  payload: z.object({ candidateId: z.string().uuid() }),
  singletonKey: (p) => p.candidateId,
  retryLimit: 3,
  retryDelaySeconds: 30,
  expireInSeconds: 300,
  async handler(p) {
    const db = getDb();
    const [c] = await db
      .select({ workspaceId: candidates.workspaceId })
      .from(candidates)
      .where(eq(candidates.id, p.candidateId));
    if (!c) return { skipped: true };
    return embedCandidates(db, c.workspaceId, [p.candidateId]);
  },
});

export const searchEmbedBackfill = defineJob({
  name: "search.embed_backfill",
  label: "Search index sweep",
  description:
    "Every 10 minutes: finds candidates with no search vector or an old one (new import, changed profile, new embedding model) and embeds them in batches.",
  payload: z.object({ workspaceId: z.string().uuid().optional() }),
  schedule: { cron: "*/10 * * * *" },
  retryLimit: 1,
  expireInSeconds: 900,
  async handler(p, ctx) {
    const db = getDb();
    const ws = p.workspaceId
      ? [{ id: p.workspaceId }]
      : [...(await db.execute<{ id: string }>(sql`select id from workspaces where active`))];
    let embedded = 0;
    for (const w of ws) {
      const r = await backfill(db, w.id, 1000);
      embedded += r.embedded;
      if (r.more)
        ctx.log("more candidates are waiting; the next sweep continues", { workspace: w.id });
    }
    return { embedded };
  },
});

export const chatPurgeJob = defineJob({
  name: "chat.purge",
  label: "Ask Magnet history cleanup",
  description:
    "Deletes Ask Magnet conversations older than 30 days and expired confirmation cards.",
  payload: z.object({}),
  schedule: { cron: "20 3 * * *" },
  retryLimit: 1,
  expireInSeconds: 300,
  async handler() {
    return chatPurge(getDb());
  },
});

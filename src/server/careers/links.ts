/**
 * Tracked links, sources and per-job traffic.
 *   /j/<job-slug>?src=<channel>&cmp=<campaign>  counts a click and sends the visitor to the job page, carrying src, cmp and tl (link code).
 * A link row is made by the link builder or on the first click (only for a known source and a tidy campaign name, and at most
 * MAX_LINKS_PER_JOB per job, so a stranger cannot fill the table).
 */
import { createHash } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import QRCode from "qrcode";
import { z } from "zod";
import type { Db } from "../db/client";
import {
  applications,
  jobEmailAliases,
  jobTraffic,
  jobs,
  sources,
  trackedLinks,
} from "../db/schema";
import { audit, E, fire, need, type Actor } from "../ats/ctx";
import { loadJob } from "../ats/jobs";
import { isCampaign, isChannelKey, jobSlug, LINK_CHANNELS } from "@/lib/careers";
import { siteConfig } from "./site";

export const MAX_LINKS_PER_JOB = 200;
const DAY = () => new Date().toISOString().slice(0, 10);

export async function ensureSource(db: Db, workspaceId: string, key: string) {
  const known = LINK_CHANNELS.find((c) => c.key === key);
  const [s] = await db
    .select()
    .from(sources)
    .where(and(eq(sources.workspaceId, workspaceId), eq(sources.key, key)));
  if (s) return s.active ? s : null;
  if (!known) return null; // an unknown channel never creates a source from public input
  const [created] = await db
    .insert(sources)
    .values({ workspaceId, key, name: known.name, kind: known.kind })
    .onConflictDoNothing()
    .returning();
  if (created) return created;
  const [again] = await db
    .select()
    .from(sources)
    .where(and(eq(sources.workspaceId, workspaceId), eq(sources.key, key)));
  return again ?? null;
}

const linkCode = (jobId: string, sourceKey: string, campaign: string | null) =>
  createHash("sha256")
    .update(`${jobId}|${sourceKey}|${campaign ?? ""}`)
    .digest("base64url")
    .replace(/[-_]/g, "x")
    .slice(0, 8)
    .toLowerCase();

export async function findOrCreateLink(
  db: Db,
  workspaceId: string,
  job: { id: string; code: string; title: string },
  sourceKey: string,
  campaign: string | null,
  createdBy: string | null = null,
) {
  const src = await ensureSource(db, workspaceId, sourceKey);
  if (!src) return null;
  const code = linkCode(job.id, sourceKey, campaign);
  const [have] = await db.select().from(trackedLinks).where(eq(trackedLinks.code, code));
  if (have) return have.workspaceId === workspaceId ? have : null;
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(trackedLinks)
    .where(eq(trackedLinks.jobId, job.id));
  if (n >= MAX_LINKS_PER_JOB) return null;
  const qs = `?src=${encodeURIComponent(sourceKey)}${campaign ? `&cmp=${encodeURIComponent(campaign)}` : ""}`;
  const [row] = await db
    .insert(trackedLinks)
    .values({
      workspaceId,
      code,
      jobId: job.id,
      sourceId: src.id,
      campaign,
      destination: `/careers/jobs/${jobSlug(job)}${qs}`,
      createdBy,
    })
    .onConflictDoNothing()
    .returning();
  if (row) return row;
  const [again] = await db.select().from(trackedLinks).where(eq(trackedLinks.code, code));
  return again ?? null;
}

async function bump(
  db: Db,
  workspaceId: string,
  jobId: string,
  sourceKey: string,
  kind: "view" | "click",
) {
  await db
    .insert(jobTraffic)
    .values({ workspaceId, jobId, day: DAY(), sourceKey, kind, n: 1 })
    .onConflictDoUpdate({
      target: [jobTraffic.jobId, jobTraffic.day, jobTraffic.sourceKey, jobTraffic.kind],
      set: { n: sql`${jobTraffic.n} + 1` },
    });
}
export const recordView = (db: Db, workspaceId: string, jobId: string, sourceKey: string | null) =>
  bump(db, workspaceId, jobId, sourceKey && isChannelKey(sourceKey) ? sourceKey : "direct", "view");

export interface ClickResult {
  location: string;
}
/** Count a click and return where to send the visitor. Unknown or malformed src/cmp still redirect (counted as direct). */
export async function recordClick(
  db: Db,
  workspaceId: string,
  job: { id: string; code: string; title: string },
  srcRaw: string | null,
  cmpRaw: string | null,
): Promise<ClickResult> {
  const src = srcRaw && isChannelKey(srcRaw) ? srcRaw : null;
  const cmp = cmpRaw && isCampaign(cmpRaw) ? cmpRaw : null;
  const link = src ? await findOrCreateLink(db, workspaceId, job, src, cmp) : null;
  if (link) {
    await db
      .update(trackedLinks)
      .set({ clicks: sql`${trackedLinks.clicks} + 1` })
      .where(eq(trackedLinks.id, link.id));
    await bump(db, workspaceId, job.id, src!, "click");
  } else await bump(db, workspaceId, job.id, "direct", "click");
  const q = new URLSearchParams();
  if (link && src) {
    q.set("src", src);
    if (cmp) q.set("cmp", cmp);
    q.set("tl", link.code);
  }
  const qs = q.toString();
  return { location: `/careers/jobs/${jobSlug(job)}${qs ? `?${qs}` : ""}` };
}

// ---- apply e-mail aliases ---------------------------------------------------------------------------------------------------------

export const aliasAddress = (code: string, channel: string, domain: string) =>
  `jobs+${code.toLowerCase()}-${channel}@${domain}`;

export async function ensureAlias(
  db: Db,
  workspaceId: string,
  jobId: string,
  jobCode: string,
  channel: string,
  domain: string,
) {
  const address = aliasAddress(jobCode, channel, domain);
  await db
    .insert(jobEmailAliases)
    .values({ workspaceId, jobId, channel, address })
    .onConflictDoNothing();
  return address;
}

// ---- staff: builder, list, stats ----------------------------------------------------------------------------------------------------

export const LinkInput = z.object({
  channel: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/),
  campaign: z
    .string()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,59}$/)
    .optional(),
  dry_run: z.boolean().optional(),
});

async function describeLink(
  db: Db,
  site: Awaited<ReturnType<typeof siteConfig>>,
  job: typeof jobs.$inferSelect,
  channel: string,
  campaign: string | null,
  withQr = false,
) {
  const qs = `?src=${encodeURIComponent(channel)}${campaign ? `&cmp=${encodeURIComponent(campaign)}` : ""}`;
  const url = `${site.baseUrl}/j/${jobSlug(job)}${qs}`;
  return {
    channel,
    campaign,
    url,
    apply_email: aliasAddress(job.code, channel, site.applyEmailDomain),
    ...(withQr ? { qr_svg: await qrSvg(url) } : {}),
  };
}

export async function qrSvg(url: string): Promise<string> {
  return QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M", width: 192 });
}

export async function createLink(actor: Actor, jobId: string, input: z.infer<typeof LinkInput>) {
  need(actor, "careers.manage");
  const job = await loadJob(actor, jobId, { write: true });
  const site = await siteConfig(actor.db, actor.workspaceId);
  const campaign = input.campaign ?? null;
  const out = await describeLink(actor.db, site, job, input.channel, campaign, true);
  if (input.dry_run)
    return { dry_run: true, would: "create the tracked link and apply e-mail", ...out };
  const link = await findOrCreateLink(
    actor.db,
    actor.workspaceId,
    job,
    input.channel,
    campaign,
    actor.userId,
  );
  if (!link) throw E.invalid("That channel is not known, or this job has too many links already");
  await ensureAlias(
    actor.db,
    actor.workspaceId,
    job.id,
    job.code,
    input.channel,
    site.applyEmailDomain,
  );
  await audit(actor, "tracked_link.created", "tracked_link", link.id, undefined, {
    job_id: job.id,
    channel: input.channel,
    campaign,
  });
  await fire(actor, "tracked_link.created", {
    tracked_link_id: link.id,
    job_id: job.id,
    channel: input.channel,
    campaign,
  });
  return { dry_run: false, id: link.id, code: link.code, ...out };
}

export async function channelsFor(actor: Actor) {
  need(actor, "careers.manage");
  return LINK_CHANNELS.map((c) => ({ key: c.key, name: c.name }));
}

/** Views, clicks and applies per channel for one job, plus every tracked link and the apply e-mail addresses. */
export async function jobSourceStats(actor: Actor, jobId: string) {
  need(actor, "careers.manage");
  const job = await loadJob(actor, jobId);
  const site = await siteConfig(actor.db, actor.workspaceId);
  const traffic = await actor.db
    .select({
      sourceKey: jobTraffic.sourceKey,
      kind: jobTraffic.kind,
      n: sql<number>`sum(${jobTraffic.n})::int`,
    })
    .from(jobTraffic)
    .where(eq(jobTraffic.jobId, job.id))
    .groupBy(jobTraffic.sourceKey, jobTraffic.kind);
  const applies = await actor.db
    .select({ key: sources.key, name: sources.name, n: sql<number>`count(*)::int` })
    .from(applications)
    .leftJoin(sources, eq(sources.id, applications.sourceId))
    .where(eq(applications.jobId, job.id))
    .groupBy(sources.key, sources.name);
  const map = new Map<
    string,
    { source: string; name: string; views: number; clicks: number; applies: number }
  >();
  const row = (key: string, name?: string) => {
    if (!map.has(key))
      map.set(key, {
        source: key,
        name: name ?? LINK_CHANNELS.find((c) => c.key === key)?.name ?? key,
        views: 0,
        clicks: 0,
        applies: 0,
      });
    return map.get(key)!;
  };
  for (const t of traffic) row(t.sourceKey)[t.kind === "view" ? "views" : "clicks"] += t.n;
  for (const a of applies) row(a.key ?? "unknown", a.name ?? "Unknown").applies += a.n;
  const links = await actor.db
    .select({ l: trackedLinks, key: sources.key })
    .from(trackedLinks)
    .leftJoin(sources, eq(sources.id, trackedLinks.sourceId))
    .where(eq(trackedLinks.jobId, job.id))
    .orderBy(desc(trackedLinks.createdAt))
    .limit(200);
  const aliases = await actor.db
    .select()
    .from(jobEmailAliases)
    .where(eq(jobEmailAliases.jobId, job.id));
  const by_source = [...map.values()].sort((a, b) => b.applies - a.applies || b.clicks - a.clicks);
  const tot = by_source.reduce(
    (s, r) => ({
      views: s.views + r.views,
      clicks: s.clicks + r.clicks,
      applies: s.applies + r.applies,
    }),
    { views: 0, clicks: 0, applies: 0 },
  );
  return {
    job_id: job.id,
    public: job.status === "open" && job.descriptionStatus === "approved" && job.careersVisible,
    public_url: `${site.baseUrl}/careers/jobs/${jobSlug(job)}`,
    totals: tot,
    by_source,
    links: links.map(({ l, key }) => ({
      id: l.id,
      code: l.code,
      channel: key ?? "other",
      campaign: l.campaign,
      clicks: l.clicks,
      applies: l.applies,
      url: `${site.baseUrl}/j/${jobSlug(job)}?src=${encodeURIComponent(key ?? "other")}${l.campaign ? `&cmp=${encodeURIComponent(l.campaign)}` : ""}`,
    })),
    apply_emails: aliases.map((a) => ({ channel: a.channel, address: a.address })),
  };
}

/** Careers settings of one job: listed on the public site, apply by date. */
export const JobCareersInput = z.object({
  careers_visible: z.boolean().optional(),
  valid_through: z.string().datetime().nullable().optional(),
  dry_run: z.boolean().optional(),
});
export async function setJobCareers(
  actor: Actor,
  jobId: string,
  input: z.infer<typeof JobCareersInput>,
) {
  need(actor, "careers.manage");
  const job = await loadJob(actor, jobId, { write: true });
  const set: Partial<typeof jobs.$inferInsert> = {};
  if (input.careers_visible !== undefined) set.careersVisible = input.careers_visible;
  if (input.valid_through !== undefined)
    set.validThrough = input.valid_through ? new Date(input.valid_through) : null;
  if (input.dry_run)
    return { dry_run: true, would: "update the careers settings", changes: Object.keys(set) };
  if (Object.keys(set).length) await actor.db.update(jobs).set(set).where(eq(jobs.id, job.id));
  await audit(
    actor,
    "job.careers_settings",
    "job",
    job.id,
    { careers_visible: job.careersVisible, valid_through: job.validThrough },
    set,
  );
  return {
    dry_run: false,
    careers_visible: set.careersVisible ?? job.careersVisible,
    valid_through:
      (set.validThrough !== undefined ? set.validThrough : job.validThrough)?.toISOString?.() ??
      null,
  };
}

/**
 * Demo extras for rediscovery, Ask Magnet and the AI usage page (development only, called by scripts/seed-demo.ts):
 * "keep me in mind for future jobs" consent for about half of the invented candidates, search vectors for everyone, a few applications that
 * have waited a long time (so "show me stuck candidates" has an answer), and invented AI call history. Safe to run again.
 */
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { aiCallTags, aiCalls, jobs, settings, users } from "../db/schema";
import { backfill } from "../search/embed";

const MARK = "demo.search_ask.v1";

export async function seedSearchAskDemo(db: Db, workspaceId: string) {
  const [done] = await db
    .select()
    .from(settings)
    .where(and(eq(settings.workspaceId, workspaceId), eq(settings.key, MARK)));
  if (done) return { skipped: true as const };

  // consent for future jobs: roughly 55%, a few who changed their mind
  await db.execute(sql`
    insert into consents (id, workspace_id, candidate_id, purpose, channel, given, given_at, text_version, source)
    select gen_random_uuid(), c.workspace_id, c.id, 'talent_pool', 'careers_site', true, now() - interval '40 days', 'v1', 'demo seed'
    from candidates c
    where c.workspace_id = ${workspaceId} and abs(hashtext(c.id::text)) % 100 < 55`);
  await db.execute(sql`
    insert into consents (id, workspace_id, candidate_id, purpose, channel, given, withdrawn_at, text_version, source)
    select gen_random_uuid(), c.workspace_id, c.id, 'talent_pool', 'careers_site', false, now() - interval '5 days', 'v1', 'demo seed'
    from candidates c
    where c.workspace_id = ${workspaceId} and abs(hashtext(c.id::text)) % 100 < 6
      and exists (select 1 from consents k where k.candidate_id = c.id and k.purpose = 'talent_pool')`);

  // applications that have waited: the sales job's first stage (so "move these 3 to Phone screen" works) and a few more
  await db.execute(sql`
    with pick as (
      select ap.id, row_number() over (order by ap.applied_at, ap.id) rn
      from applications ap join jobs j on j.id = ap.job_id join job_stages js on js.id = ap.stage_id
      where ap.workspace_id = ${workspaceId} and ap.status = 'active' and j.status = 'open' and j.title ilike '%sales%' and js.position = 0
    )
    update applications set stage_entered_at = now() - make_interval(days => 22 - p.rn::int),
      last_activity_at = now() - make_interval(days => 22 - p.rn::int)
    from pick p where applications.id = p.id and p.rn <= 8`);
  await db.execute(sql`
    with pick as (
      select ap.id, row_number() over (order by ap.applied_at, ap.id) rn
      from applications ap join jobs j on j.id = ap.job_id join job_stages js on js.id = ap.stage_id
      where ap.workspace_id = ${workspaceId} and ap.status = 'active' and j.status = 'open' and js.position = 1 and j.title not ilike '%sales%'
    )
    update applications set stage_entered_at = now() - make_interval(days => 9 + (p.rn::int % 5))
    from pick p where applications.id = p.id and p.rn <= 6`);

  const embedded = await backfill(db, workspaceId, 2000);

  // invented AI call history for the usage page
  const people = await db.select({ id: users.id, email: users.email }).from(users);
  const by = (e: string) => people.find((p) => p.email === e)?.id ?? null;
  const rec = by("rohan.recruiter@example.test");
  const adm = by("asha.admin@example.test");
  const mgr = by("meera.manager@example.test");
  const jobRows = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(eq(jobs.workspaceId, workspaceId));
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const plan: {
    task: string;
    model: string;
    inP: number;
    outP: number;
    per: number;
    users: (string | null)[];
    lat: number;
  }[] = [
    {
      task: "parse_resume",
      model: "gpt-4.1-mini",
      inP: 0.4,
      outP: 1.6,
      per: 14,
      users: [null, rec],
      lat: 2600,
    },
    {
      task: "score_match",
      model: "gpt-4.1",
      inP: 2,
      outP: 8,
      per: 9,
      users: [rec, mgr],
      lat: 5200,
    },
    {
      task: "summarise",
      model: "gpt-4.1-mini",
      inP: 0.4,
      outP: 1.6,
      per: 6,
      users: [rec, adm],
      lat: 1800,
    },
    {
      task: "chat",
      model: "gpt-4.1-mini",
      inP: 0.4,
      outP: 1.6,
      per: 8,
      users: [rec, mgr, adm],
      lat: 1500,
    },
    {
      task: "embed",
      model: "text-embedding-3-small",
      inP: 0.02,
      outP: 0,
      per: 10,
      users: [null],
      lat: 350,
    },
    {
      task: "jd_write",
      model: "gpt-4.1-mini",
      inP: 0.4,
      outP: 1.6,
      per: 1,
      users: [rec],
      lat: 6500,
    },
  ];
  const rows: (typeof aiCalls.$inferInsert)[] = [];
  const tags: { idx: number; jobId: string; feature: string }[] = [];
  for (let d = 29; d >= 0; d--) {
    for (const p of plan) {
      const n = Math.max(0, Math.round(p.per * (0.4 + rnd() * 1.2)));
      for (let k = 0; k < n; k++) {
        const cache = p.task !== "embed" && p.task !== "chat" && rnd() < 0.18;
        const inT = cache
          ? 0
          : Math.round(p.task === "embed" ? 600 + rnd() * 900 : 900 + rnd() * 3500);
        const outT = cache || p.outP === 0 ? 0 : Math.round(120 + rnd() * 700);
        const at = new Date(Date.now() - d * 86_400_000 - Math.floor(rnd() * 8 * 3_600_000));
        const cost = (inT * p.inP + outT * p.outP) / 1_000_000;
        rows.push({
          workspaceId,
          task: p.task,
          provider: "openai",
          model: p.model,
          promptVersion: "demo-seed",
          inputTokens: inT,
          outputTokens: outT,
          costUsd: cost.toFixed(6),
          latencyMs: cache ? 6 : Math.round(p.lat * (0.6 + rnd() * 0.9)),
          cacheHit: cache,
          status: rnd() < 0.015 ? "error" : "ok",
          createdBy: p.users[Math.floor(rnd() * p.users.length)],
          createdAt: at,
        });
        if ((p.task === "score_match" || p.task === "chat") && jobRows.length && !cache)
          tags.push({
            idx: rows.length - 1,
            jobId: jobRows[Math.floor(rnd() * jobRows.length)].id,
            feature: p.task === "chat" ? "ask_magnet" : "screening",
          });
      }
    }
  }
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    const inserted = await db.insert(aiCalls).values(chunk).returning({ id: aiCalls.id });
    const t = tags.filter((x) => x.idx >= i && x.idx < i + 500);
    if (t.length)
      await db
        .insert(aiCallTags)
        .values(
          t.map((x) => ({
            callId: inserted[x.idx - i].id,
            workspaceId,
            jobId: x.jobId,
            feature: x.feature,
          })),
        )
        .onConflictDoNothing();
  }
  await db.insert(settings).values({ workspaceId, key: MARK, value: "1" }).onConflictDoNothing();
  return { skipped: false as const, embedded: embedded.embedded, aiCalls: rows.length };
}

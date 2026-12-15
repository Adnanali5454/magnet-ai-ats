/**
 * Time based triggers. One minute job (`automations.tick`) asks every workflow with a schedule trigger whether its cron fired in the last
 * 30 minutes. The run key is the fire time, so a repeated tick, two workers or a restart can never start the same fire twice. A server that
 * was down for longer than 30 minutes skips that fire instead of sending a "good morning" digest at noon.
 */
import { CronExpressionParser } from "cron-parser";
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { automationVersions, automationWorkflows } from "../db/schema";
import { describeCron, nextRuns, validateCron, DEFAULT_TZ } from "../queue/cron";
import { isKilled } from "./dispatch";
import { normaliseSettings, type Graph } from "./graph";
import { createRun, kickRun } from "./runs";

export const CRON_WINDOW_MS = 30 * 60_000;

export function cronPreview(cron: string, tz = DEFAULT_TZ, count = 5, from = new Date()) {
  validateCron(cron, tz);
  return {
    human: describeCron(cron, tz),
    tz,
    next: nextRuns(cron, tz, count, from).map((d) => d.toISOString()),
  };
}

export async function fireDueSchedules(db: Db, now = new Date()): Promise<string[]> {
  const wfs = await db
    .select()
    .from(automationWorkflows)
    .where(
      and(
        eq(automationWorkflows.status, "on"),
        eq(automationWorkflows.killed, false),
        eq(automationWorkflows.triggerType, "schedule"),
      ),
    );
  const made: string[] = [];
  const killedWs = new Map<string, boolean>();
  for (const wf of wfs) {
    if (!killedWs.has(wf.workspaceId))
      killedWs.set(wf.workspaceId, await isKilled(db, wf.workspaceId));
    if (killedWs.get(wf.workspaceId) || !wf.publishedVersionId) continue;
    const cfg = (wf.triggerConfig ?? {}) as { cron?: string; tz?: string };
    if (!cfg.cron) continue;
    let fire: Date;
    try {
      validateCron(cfg.cron, cfg.tz ?? DEFAULT_TZ);
      fire = CronExpressionParser.parse(cfg.cron, { tz: cfg.tz ?? DEFAULT_TZ, currentDate: now })
        .prev()
        .toDate();
    } catch {
      continue;
    }
    if (now.getTime() - fire.getTime() > CRON_WINDOW_MS) continue;
    const [ver] = await db
      .select()
      .from(automationVersions)
      .where(eq(automationVersions.id, wf.publishedVersionId));
    if (!ver) continue;
    void normaliseSettings;
    const r = await createRun(db, {
      workflow: wf,
      version: ver,
      graph: ver.graph as Graph,
      triggerType: "schedule",
      eventType: "schedule",
      idempotencyKey: `cron:${fire.toISOString()}`,
      input: { fired_at: fire.toISOString(), cron: cfg.cron },
      subject: { applicationId: null, candidateId: null },
    });
    if (r.created) {
      made.push(r.id);
      await kickRun(r.id);
    }
  }
  return made;
}

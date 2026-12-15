/**
 * Event to run. `emit()` (webhooks/outbound.ts) calls `dispatchEvent` for every event it records, so any feature that already raises a
 * webhook event also starts workflows. Safety here, before a run exists: global and per workflow kill switches, an hourly rate limit per
 * workflow, and the loop guard (a run started by an automation carries a depth and the chain of workflows that led to it).
 */
import { and, eq, gte, isNull, ne, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import type { Db } from "../db/client";
import {
  automationEffects,
  automationRuns,
  automationSettings,
  automationVersions,
  automationWorkflows,
} from "../db/schema";
import { log } from "../log";
import { redact } from "./context";
import { normaliseSettings, type Graph } from "./graph";
import { createRun, kickRun } from "./runs";
import { subjectOf, triggerTypesFor } from "./triggers";
import { automationScope, MAX_DEPTH } from "./types";

/** A candidate answered: messages sent to them before now are no longer "waiting for a reply". */
export async function markReplied(db: Db, workspaceId: string, candidateId: string): Promise<void> {
  await db
    .update(automationEffects)
    .set({ repliedAt: new Date() })
    .where(
      and(
        eq(automationEffects.workspaceId, workspaceId),
        eq(automationEffects.candidateId, candidateId),
        eq(automationEffects.kind, "send_message"),
        isNull(automationEffects.repliedAt),
      ),
    );
}

export async function isKilled(db: Db, workspaceId: string): Promise<boolean> {
  const [s] = await db
    .select({ k: automationSettings.killAll })
    .from(automationSettings)
    .where(eq(automationSettings.workspaceId, workspaceId));
  return !!s?.k;
}

export async function dispatchEvent(
  db: Db,
  workspaceId: string,
  eventType: string,
  payload: Record<string, unknown>,
  opts: { eventId?: string } = {},
): Promise<string[]> {
  if (
    (eventType === "message.received" || eventType === "portal.message_received") &&
    typeof payload.candidate_id === "string"
  )
    await markReplied(db, workspaceId, payload.candidate_id);
  const defs = triggerTypesFor(eventType);
  if (!defs.length) return [];
  if (await isKilled(db, workspaceId)) return [];
  const wfs = await db
    .select()
    .from(automationWorkflows)
    .where(
      and(
        eq(automationWorkflows.workspaceId, workspaceId),
        eq(automationWorkflows.status, "on"),
        eq(automationWorkflows.killed, false),
        sql`${automationWorkflows.triggerType} in ${defs.map((d) => d.type)}`,
      ),
    );
  if (!wfs.length) return [];
  const scope = automationScope.getStore();
  const eventId =
    opts.eventId ??
    createHash("sha256")
      .update(`${eventType}:${JSON.stringify(payload)}`)
      .digest("hex")
      .slice(0, 32);
  const made: string[] = [];
  for (const wf of wfs) {
    const def = defs.find((d) => d.type === wf.triggerType)!;
    const config = (wf.triggerConfig ?? {}) as Record<string, unknown>;
    if (def.type === "event" && config.event !== eventType) continue;
    if (!def.match({ ...config, __workflowId: wf.id }, payload)) continue;
    if (!wf.publishedVersionId) continue;
    const [ver] = await db
      .select()
      .from(automationVersions)
      .where(eq(automationVersions.id, wf.publishedVersionId));
    if (!ver) continue;
    const settings = normaliseSettings(ver.settings);
    const sub = subjectOf(payload);
    const depth = scope ? scope.depth + 1 : 0;
    const chain = scope ? [...scope.chain, scope.workflowId] : [];
    let skip: string | null = null;
    if (scope && depth > MAX_DEPTH)
      skip = `Loop guard: automations started each other ${MAX_DEPTH} times in a row`;
    else if (scope && chain.includes(wf.id))
      skip = "Loop guard: this workflow is already part of the chain that started it";
    else {
      const [{ n }] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(automationRuns)
        .where(
          and(
            eq(automationRuns.workflowId, wf.id),
            eq(automationRuns.mode, "live"),
            ne(automationRuns.status, "skipped"),
            gte(automationRuns.createdAt, new Date(Date.now() - 3_600_000)),
          ),
        );
      if (n >= settings.maxRunsPerHour)
        skip = `Rate limit: more than ${settings.maxRunsPerHour} runs in an hour`;
    }
    const r = await createRun(db, {
      workflow: wf,
      version: ver,
      graph: ver.graph as Graph,
      triggerType: def.type,
      eventType,
      idempotencyKey: `${eventType}:${eventId}`,
      input: redact(payload) as Record<string, unknown>,
      subject: sub,
      depth,
      chain,
      parentRunId: scope?.runId ?? null,
      skip,
    });
    if (r.created && !skip) {
      made.push(r.id);
      await kickRun(r.id);
    }
    if (r.created && skip) log.warn("automation skipped", { workflow: wf.id, reason: skip });
  }
  return made;
}

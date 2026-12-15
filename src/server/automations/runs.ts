/** Creating and kicking runs. A run row is the whole truth: the queue job only carries its id. */
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { automationRuns, automationWorkflows } from "../db/schema";
import { log } from "../log";
import { getJobQueue } from "../queue/service";
import { triggerOf, type Graph } from "./graph";
import { newCursor } from "./types";

type Wf = typeof automationWorkflows.$inferSelect;

export interface NewRun {
  workflow: Wf;
  version: { id: string; version: number } | null;
  graph: Graph;
  triggerType: string;
  eventType?: string | null;
  idempotencyKey: string;
  input: Record<string, unknown>;
  subject: { applicationId: string | null; candidateId: string | null };
  mode?: "live" | "dry_run";
  depth?: number;
  chain?: string[];
  parentRunId?: string | null;
  skip?: string | null;
  createdBy?: string | null;
}

export async function createRun(db: Db, n: NewRun): Promise<{ id: string; created: boolean }> {
  const trig = n.graph.nodes.find((x) => x.type === "trigger");
  const cursor = newCursor(trig ? [trig.id] : []);
  const rows = await db
    .insert(automationRuns)
    .values({
      workspaceId: n.workflow.workspaceId,
      workflowId: n.workflow.id,
      versionId: n.version?.id ?? null,
      version: n.version?.version ?? null,
      mode: n.mode ?? "live",
      status: n.skip ? "skipped" : "queued",
      triggerType: n.triggerType,
      eventType: n.eventType ?? null,
      idempotencyKey: n.idempotencyKey,
      subjectType: n.subject.applicationId
        ? "application"
        : n.subject.candidateId
          ? "candidate"
          : "none",
      subjectId: n.subject.applicationId ?? n.subject.candidateId,
      candidateId: n.subject.candidateId,
      input: n.input,
      cursor: cursor as never,
      depth: n.depth ?? 0,
      chain: n.chain ?? [],
      parentRunId: n.parentRunId ?? null,
      skipReason: n.skip ?? null,
      finishedAt: n.skip ? new Date() : null,
      createdBy: n.createdBy ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: automationRuns.id });
  if (rows.length) return { id: rows[0].id, created: true };
  const [ex] = await db
    .select({ id: automationRuns.id })
    .from(automationRuns)
    .where(
      and(
        eq(automationRuns.workflowId, n.workflow.id),
        eq(automationRuns.idempotencyKey, n.idempotencyKey),
      ),
    );
  return { id: ex.id, created: false };
}

const inlineOn = () => (process.env.MAGNET_AUTOMATIONS_INLINE ?? "off").toLowerCase() === "on";

/** Ask for a run to be worked on soon. Failure is fine: the one minute sweep picks up anything due. */
export async function kickRun(runId: string): Promise<void> {
  try {
    if (inlineOn()) {
      const { getDb } = await import("../db/client");
      const { executeRun } = await import("./engine");
      void executeRun(getDb(), runId).catch((e) =>
        log.warn("inline run failed", { error: String(e) }),
      );
      return;
    }
    await getJobQueue().enqueue("automations.run", { runId }, { singletonKey: runId });
  } catch (e) {
    log.warn("run not queued", { runId, error: e instanceof Error ? e.message : String(e) });
  }
}

export { triggerOf };

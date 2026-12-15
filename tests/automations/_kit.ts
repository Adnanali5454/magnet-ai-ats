/* eslint-disable @typescript-eslint/no-explicit-any */
/** Test kit for workflows: actors, a job with the standard stages, applicants, a collecting queue, a recording messenger, graph builders. */
import type { TestDb } from "../helpers/setup-test-db";
import { makeActors, newCandidate, openJob, stageByName } from "../ats/_kit";
import * as A from "../../src/server/ats/applications";
import type { Actor } from "../../src/server/ats/ctx";
import { setJobQueue } from "../../src/server/queue/service";
import type { JobQueue } from "../../src/server/queue/types";
import {
  setWorkflowMessenger,
  type SendRequest,
  type WorkflowMessenger,
} from "../../src/server/automations/messenger";
import * as S from "../../src/server/automations/service";
import type { GEdge, GNode, Graph } from "../../src/server/automations/graph";

export const queued: { name: string; payload: any }[] = [];
class Collect implements JobQueue {
  async enqueue(name: string, payload?: unknown) {
    queued.push({ name, payload });
    return "job";
  }
  async schedule() {}
}
export function useCollectingQueue() {
  process.env.MAGNET_AUTOMATIONS_INLINE = "off";
  process.env.MAGNET_AUTOMATION_RETRY_BASE_MS = "1000";
  queued.length = 0;
  setJobQueue(new Collect());
}

/** A messenger that remembers what it was asked and dedupes by key like a real provider with idempotency keys. */
export class RecordingMessenger implements WorkflowMessenger {
  sent = new Map<string, SendRequest>();
  attempts = 0;
  /** throw this many times before working */
  failFirst = 0;
  /** record the message but then fail (the provider got it, the answer was lost) */
  loseAnswerOnce = new Set<string>();
  async wasSent(key: string) {
    return this.sent.has(key);
  }
  async send(_db: any, req: SendRequest) {
    this.attempts++;
    if (this.failFirst > 0) {
      this.failFirst--;
      throw new Error("provider timeout");
    }
    if (!this.sent.has(req.idempotencyKey)) this.sent.set(req.idempotencyKey, req);
    if (this.loseAnswerOnce.delete(req.idempotencyKey)) throw new Error("answer lost");
    return { status: "sent" as const, provider: "recording" };
  }
}
export function useMessenger() {
  const m = new RecordingMessenger();
  setWorkflowMessenger(m);
  return m;
}

export async function world(t: TestDb) {
  const people = await makeActors(t);
  const job = await openJob(people.admin, { title: "Event Executive" });
  const screen = await stageByName(people.admin, job.id, "Screen");
  const tech = await stageByName(people.admin, job.id, "Technical round");
  const offer = await stageByName(people.admin, job.id, "Offer");
  return { people, job, stages: { screen, tech, offer } };
}

let n = 0;
export async function applicant(a: Actor, jobId: string, over: Record<string, unknown> = {}) {
  n++;
  const c = await newCandidate(a, { fullName: `Priya Sharma ${n}`, ...over } as any);
  const app = await A.addApplication(a, { candidateId: c.id, jobId });
  return { candidate: c, applicationId: app.id as string };
}

export const node = (
  id: string,
  type: GNode["type"],
  data: Record<string, unknown>,
  label?: string,
): GNode => ({
  id,
  type,
  label: label ?? id,
  position: { x: 0, y: 0 },
  data,
});
let en = 0;
export const edge = (source: string, target: string, handle?: string): GEdge => ({
  id: `e${++en}`,
  source,
  target,
  ...(handle ? { handle } : {}),
});
export const act = (kind: string, rest: Record<string, unknown> = {}) => ({
  kind,
  onError: "stop",
  retries: 2,
  ...rest,
});
export const trig = (type: string, config: Record<string, unknown> = {}) =>
  node("t", "trigger", { type, config }, "Trigger");
export const chain = (nodes: GNode[]): Graph => ({
  nodes,
  edges: nodes.slice(1).map((x, i) => edge(nodes[i].id, x.id)),
});

/** Create, fill and publish a workflow as a person. */
export async function publishGraph(
  a: Actor,
  name: string,
  graph: Graph,
  settings?: Record<string, unknown>,
) {
  const wf: any = await S.createWorkflow(a, { name, graph: graph as any });
  if (settings) await S.saveDraft(a, wf.id, { settings: settings as any });
  const out: any = await S.publish(a, wf.id, { human: true, note: "test" });
  return out as { id: string; status: string };
}

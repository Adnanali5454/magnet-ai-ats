import { AsyncLocalStorage } from "node:async_hooks";
import type { Db } from "../db/client";
import type { Actor } from "../ats/ctx";
import type { Ctx } from "./context";
import type { GNode, Graph, WorkflowSettings } from "./graph";

export class StepError extends Error {
  constructor(
    message: string,
    /** a retry can help (a provider timed out); false for rules and refusals */
    public retryable = false,
  ) {
    super(message);
  }
}

export interface Cursor {
  ready: string[];
  done: Record<string, true>;
  outputs: Record<string, unknown>;
  vars: Record<string, unknown>;
  /** a person approved this run at an approval step, so moves into Offer or Hired stages may go on */
  approved: boolean;
  seq: number;
  attempts: Record<string, number>;
  pendingWake?: { nodeId: string } | null;
  pendingApproval?: {
    nodeId: string;
    implicit: boolean;
    title: string;
    expiresAt: string;
    approverIds: string[];
    onExpire: "rejected" | "stop";
  } | null;
  /** set when an action deferred itself (quiet hours, daily cap) */
  deferred?: { nodeId: string; reason: string } | null;
}
export const newCursor = (first: string[]): Cursor => ({
  ready: first,
  done: {},
  outputs: {},
  vars: {},
  approved: false,
  seq: 0,
  attempts: {},
  pendingWake: null,
  pendingApproval: null,
  deferred: null,
});

export interface StepCtx {
  db: Db;
  workspaceId: string;
  runId: string;
  workflowId: string;
  node: GNode;
  graph: Graph;
  ctx: Ctx;
  dryRun: boolean;
  actor: Actor;
  settings: WorkflowSettings;
  /** unique per node in this run; retries reuse it */
  effectKey: string;
  cursor: Cursor;
  now: Date;
}
export interface StepResult {
  output: unknown;
  /** which exit to follow (condition, branch, approval); omitted: every plain exit */
  handle?: string;
  /** pause until then; the step finishes when the run wakes */
  wait?: { until: Date; reason?: string };
  /** run this same node again at the time (quiet hours, daily cap) */
  defer?: { until: Date; reason: string };
  /** stop here until a person decides; implicit: asked by the engine (a big audience), not by an approval node */
  approval?: {
    title: string;
    implicit: boolean;
    expireHours?: number;
    approverIds?: string[];
    onExpire?: "rejected" | "stop";
  };
  effectKey?: string;
  /** shown in the log instead of "ok", for a dry run */
  would?: boolean;
  /** set variables for later steps */
  vars?: Record<string, unknown>;
  /** the step decided the whole run is over (an End step) */
  end?: boolean;
}

/** Who is running things now: loop guard state carried by async context, read by the event dispatcher. */
export interface AutomationScope {
  runId: string;
  workflowId: string;
  depth: number;
  chain: string[];
}
export const automationScope = new AsyncLocalStorage<AutomationScope>();

export const MAX_DEPTH = 4;
export const LEASE_MS = 90_000;

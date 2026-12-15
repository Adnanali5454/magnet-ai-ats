/**
 * The workflow graph: types, validation, diff and the catalogue of node kinds. Pure code (no database), also used by the browser canvas
 * through `@/server/automations/graph` type imports only. A graph has exactly one trigger node, no cycles, and every other node must be
 * reachable from it. Cycles are refused here and again at run time (step budget, chain guard), because a graph can be imported.
 */
import { z } from "zod";

export const NODE_TYPES = [
  "trigger",
  "condition",
  "branch",
  "action",
  "wait",
  "approval",
  "ai",
  "map",
  "subworkflow",
  "end",
] as const;
export type NodeType = (typeof NODE_TYPES)[number];

/** Action kinds. There is deliberately no reject, no send_offer and no hire: those stay a person's click. */
export const ACTION_KINDS = [
  "move_stage",
  "assign",
  "tag",
  "add_to_pool",
  "send_message",
  "post_teams",
  "create_task",
  "send_booking_link",
  "run_ai_screen",
  "call_webhook",
  "connector",
  "mailchimp_add",
] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

/** Actions that reach a person outside the team or a system outside Magnet. A dry run never performs them. */
export const OUTWARD_KINDS: readonly ActionKind[] = [
  "send_message",
  "post_teams",
  "call_webhook",
  "connector",
  "mailchimp_add",
  "send_booking_link",
];

export const TRIGGER_TYPES = [
  "application_created",
  "stage_changed",
  "score_threshold",
  "form_submitted",
  "interview_done",
  "offer_signed",
  "no_reply",
  "schedule",
  "inbound_webhook",
  "composio_trigger",
  "event",
] as const;
export type TriggerType = (typeof TRIGGER_TYPES)[number];

export interface GNode {
  id: string;
  type: NodeType;
  label?: string;
  position: { x: number; y: number };
  data: Record<string, unknown>;
}
export interface GEdge {
  id: string;
  source: string;
  target: string;
  /** condition: "true" | "false"; branch: a case id or "default"; approval: "approved" | "rejected"; others: omitted */
  handle?: string;
}
export interface Graph {
  nodes: GNode[];
  edges: GEdge[];
}

export const EMPTY_GRAPH: Graph = { nodes: [], edges: [] };

export interface WorkflowSettings {
  /** runs started per hour for this workflow; extra events are recorded as skipped */
  maxRunsPerHour: number;
  /** messages and webhook calls per day; the next send waits for tomorrow */
  dailySendCap: number;
  /** no candidate messages inside this window (local time of tz); the send waits until it ends */
  quietHours: { start: string; end: string; tz: string } | null;
  /** a message step that would reach more people than this pauses for a person */
  bulkApprovalThreshold: number;
  /** step budget for one run (loop guard) */
  maxSteps: number;
}
export const DEFAULT_SETTINGS: WorkflowSettings = {
  maxRunsPerHour: 120,
  dailySendCap: 500,
  quietHours: null,
  bulkApprovalThreshold: 20,
  maxSteps: 60,
};
export const SettingsSchema = z.object({
  maxRunsPerHour: z.number().int().min(1).max(10_000).default(DEFAULT_SETTINGS.maxRunsPerHour),
  dailySendCap: z.number().int().min(0).max(100_000).default(DEFAULT_SETTINGS.dailySendCap),
  quietHours: z
    .object({
      start: z.string().regex(/^\d{2}:\d{2}$/),
      end: z.string().regex(/^\d{2}:\d{2}$/),
      tz: z.string().max(60).default("Asia/Kolkata"),
    })
    .nullable()
    .default(null),
  bulkApprovalThreshold: z.number().int().min(1).max(10_000).default(20),
  maxSteps: z.number().int().min(5).max(200).default(60),
});
export const normaliseSettings = (v: unknown): WorkflowSettings =>
  SettingsSchema.parse(v && typeof v === "object" ? v : {});

// ---- node configuration ---------------------------------------------------------------------------------------------------------------
const str = (n = 500) => z.string().max(n);
export const Cond = z.object({
  path: str(120).min(1),
  op: z.enum([
    "eq",
    "neq",
    "gt",
    "gte",
    "lt",
    "lte",
    "contains",
    "in",
    "exists",
    "not_exists",
    "starts_with",
  ]),
  value: z.unknown().optional(),
});
export type Cond = z.infer<typeof Cond>;
const ConditionData = z.object({
  match: z.enum(["all", "any"]).default("all"),
  conditions: z.array(Cond).min(1).max(20),
});
const BranchData = z.object({
  path: str(120).min(1),
  cases: z
    .array(z.object({ id: str(40).min(1), equals: z.unknown() }))
    .min(1)
    .max(12),
});
const WaitData = z
  .object({
    amount: z.number().int().min(1).max(3650).optional(),
    unit: z.enum(["minutes", "hours", "days"]).default("hours"),
    /** wait until a clock time instead, for example "09:00" in tz */
    untilTime: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .optional(),
    tz: str(60).default("Asia/Kolkata"),
  })
  .refine((d) => d.amount !== undefined || d.untilTime !== undefined, {
    message: "Set how long to wait",
  });
const ApprovalData = z.object({
  title: str(160).default("Please check this before the workflow goes on"),
  /** people allowed to decide; empty means any Magnet Admin or Recruiter */
  approverIds: z.array(z.string().uuid()).max(10).default([]),
  expireHours: z.number().int().min(1).max(720).default(72),
  /** what happens when nobody decides in time */
  onExpire: z.enum(["rejected", "stop"]).default("stop"),
});
const AiData = z.object({
  mode: z.enum(["summarise", "classify", "extract", "score", "write_message"]),
  prompt: str(1500).default(""),
  labels: z.array(str(40)).max(12).default([]),
  fields: z.array(str(40)).max(12).default([]),
  /** where the text comes from, for example {{candidate.headline}} */
  input: str(4000).default(""),
  /** the name the answer is stored under in `vars` */
  saveAs: str(40).default("ai"),
});
const MapData = z.object({
  values: z
    .array(z.object({ key: str(40).min(1), value: str(2000) }))
    .min(1)
    .max(30),
});
const SubData = z.object({ workflowId: z.string().uuid() });

const ActionBase = z.object({
  onError: z.enum(["stop", "continue"]).default("stop"),
  retries: z.number().int().min(0).max(5).default(2),
});
const ActionData = z.discriminatedUnion("kind", [
  ActionBase.extend({
    kind: z.literal("move_stage"),
    stage: str(80).min(1),
  }),
  ActionBase.extend({ kind: z.literal("assign"), userId: str(80).min(1) }),
  ActionBase.extend({ kind: z.literal("tag"), tag: str(60).min(1) }),
  ActionBase.extend({ kind: z.literal("add_to_pool"), poolId: str(80).min(1) }),
  ActionBase.extend({
    kind: z.literal("send_message"),
    channel: z.enum(["email", "whatsapp", "sms"]).default("email"),
    templateKey: str(60).optional(),
    subject: str(200).optional(),
    body: str(4000).optional(),
    /** subject (the person in the run), or everyone in a pool or a stage */
    audience: z
      .object({
        kind: z.enum(["subject", "pool", "stage"]).default("subject"),
        id: str(80).optional(),
      })
      .default({ kind: "subject" }),
  }),
  ActionBase.extend({
    kind: z.literal("post_teams"),
    target: z.enum(["ops", "chat", "user"]).default("ops"),
    chatId: str(200).optional(),
    userEmail: str(200).optional(),
    title: str(160).default("Magnet"),
    text: str(2000).min(1),
  }),
  ActionBase.extend({
    kind: z.literal("create_task"),
    title: str(200).min(2),
    assigneeId: str(80).optional(),
    dueInHours: z.number().int().min(0).max(8760).optional(),
  }),
  ActionBase.extend({
    kind: z.literal("send_booking_link"),
    interviewerIds: z.array(str(80)).min(1).max(12),
    type: str(30).default("video"),
  }),
  ActionBase.extend({ kind: z.literal("run_ai_screen") }),
  ActionBase.extend({
    kind: z.literal("call_webhook"),
    url: str(1000).min(8),
    method: z.enum(["POST", "PUT", "PATCH"]).default("POST"),
    /** JSON text; may use {{...}} */
    body: str(8000).default(""),
    secretId: str(80).optional(),
  }),
  ActionBase.extend({
    kind: z.literal("connector"),
    connector: str(40).min(1),
    action: str(60).min(1),
    input: z.record(z.string(), z.unknown()).default({}),
  }),
  ActionBase.extend({
    kind: z.literal("mailchimp_add"),
    audienceId: str(80).min(1),
    tags: z.array(str(40)).max(10).default([]),
  }),
]);

const TriggerData = z.object({
  type: z.enum(TRIGGER_TYPES),
  config: z.record(z.string(), z.unknown()).default({}),
});

const SCHEMAS: Record<NodeType, z.ZodType> = {
  trigger: TriggerData,
  condition: ConditionData,
  branch: BranchData,
  action: ActionData,
  wait: WaitData,
  approval: ApprovalData,
  ai: AiData,
  map: MapData,
  subworkflow: SubData,
  end: z.object({}).passthrough(),
};

export const GraphSchema = z.object({
  nodes: z
    .array(
      z.object({
        id: z.string().min(1).max(60),
        type: z.enum(NODE_TYPES),
        label: z.string().max(120).optional(),
        position: z.object({ x: z.number(), y: z.number() }).default({ x: 0, y: 0 }),
        data: z.record(z.string(), z.unknown()).default({}),
      }),
    )
    .max(120),
  edges: z
    .array(
      z.object({
        id: z.string().min(1).max(80),
        source: z.string().min(1).max(60),
        target: z.string().min(1).max(60),
        handle: z.string().max(60).optional(),
      }),
    )
    .max(300),
});

export interface Problem {
  node?: string;
  message: string;
}
export interface Validation {
  ok: boolean;
  errors: Problem[];
  warnings: Problem[];
}

export function outgoing(g: Graph, id: string, handle?: string): GEdge[] {
  return g.edges.filter((e) => e.source === id && (handle === undefined || e.handle === handle));
}

/** Depth first search for a cycle; returns one node on it or null. */
export function findCycle(g: Graph): string | null {
  const color = new Map<string, 1 | 2>();
  const adj = new Map<string, string[]>();
  for (const e of g.edges) adj.set(e.source, [...(adj.get(e.source) ?? []), e.target]);
  const visit = (n: string): string | null => {
    color.set(n, 1);
    for (const m of adj.get(n) ?? []) {
      if (color.get(m) === 1) return m;
      if (!color.has(m)) {
        const c = visit(m);
        if (c) return c;
      }
    }
    color.set(n, 2);
    return null;
  };
  for (const n of g.nodes)
    if (!color.has(n.id)) {
      const c = visit(n.id);
      if (c) return c;
    }
  return null;
}

export function validateGraph(raw: unknown, opts: { publish?: boolean } = {}): Validation {
  const errors: Problem[] = [];
  const warnings: Problem[] = [];
  const parsed = GraphSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => ({ message: `${i.path.join(".")}: ${i.message}` })),
      warnings,
    };
  }
  const g = parsed.data as Graph;
  const ids = new Set<string>();
  for (const n of g.nodes) {
    if (ids.has(n.id)) errors.push({ node: n.id, message: `Two nodes share the id ${n.id}` });
    ids.add(n.id);
    const r = SCHEMAS[n.type].safeParse(n.data);
    if (!r.success)
      errors.push({
        node: n.id,
        message: `${n.label ?? n.type}: ${r.error.issues.map((i) => `${i.path.join(".") || "settings"} ${i.message}`).join("; ")}`,
      });
  }
  if (opts.publish)
    for (const n of g.nodes)
      if (/"CHOOSE_[A-Z_]+"/.test(JSON.stringify(n.data)))
        errors.push({
          node: n.id,
          message: `${n.label ?? n.type}: choose a value where it says CHOOSE_...`,
        });
  const triggers = g.nodes.filter((n) => n.type === "trigger");
  if (triggers.length !== 1)
    errors.push({ message: triggers.length ? "Use exactly one trigger" : "Add a trigger" });
  const edgeIds = new Set<string>();
  for (const e of g.edges) {
    if (edgeIds.has(e.id)) errors.push({ message: `Two connections share the id ${e.id}` });
    edgeIds.add(e.id);
    if (!ids.has(e.source) || !ids.has(e.target))
      errors.push({ message: `A connection points to a step that does not exist (${e.id})` });
    if (e.source === e.target)
      errors.push({ node: e.source, message: "A step cannot lead to itself" });
  }
  if (triggers[0] && g.edges.some((e) => e.target === triggers[0].id))
    errors.push({ node: triggers[0].id, message: "Nothing can lead into the trigger" });
  for (const n of g.nodes) {
    if (n.type === "end" && g.edges.some((e) => e.source === n.id))
      errors.push({ node: n.id, message: "Nothing can follow an End step" });
    const handles = g.edges.filter((e) => e.source === n.id).map((e) => e.handle ?? "");
    const allowed =
      n.type === "condition"
        ? ["true", "false"]
        : n.type === "approval"
          ? ["approved", "rejected"]
          : n.type === "branch"
            ? [
                "default",
                ...((n.data.cases as { id: string }[] | undefined)?.map((c) => c.id) ?? []),
              ]
            : [""];
    for (const h of handles)
      if (!allowed.includes(h))
        errors.push({ node: n.id, message: `${n.label ?? n.type}: unknown exit "${h}"` });
  }
  if (!errors.length) {
    const cyc = findCycle(g);
    if (cyc)
      errors.push({
        node: cyc,
        message:
          "Steps lead back to an earlier step. A workflow cannot loop; split it in two instead",
      });
  }
  if (triggers[0] && !errors.length) {
    const seen = new Set<string>();
    const stack = [triggers[0].id];
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const e of outgoing(g, id)) stack.push(e.target);
    }
    for (const n of g.nodes)
      if (!seen.has(n.id))
        (opts.publish ? errors : warnings).push({
          node: n.id,
          message: `${n.label ?? n.type} is not connected to the trigger`,
        });
    if (g.nodes.length < 2 && opts.publish)
      errors.push({ message: "Add at least one step after the trigger" });
    for (const n of g.nodes) {
      if (n.type === "condition") {
        const hs = outgoing(g, n.id).map((e) => e.handle);
        if (!hs.includes("true") && !hs.includes("false"))
          warnings.push({ node: n.id, message: "A condition without exits does nothing" });
      }
      if (n.type === "approval" && !outgoing(g, n.id, "approved").length)
        warnings.push({ node: n.id, message: "Nothing follows when this is approved" });
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}

export function triggerOf(g: Graph): { type: TriggerType; config: Record<string, unknown> } | null {
  const n = g.nodes.find((x) => x.type === "trigger");
  if (!n) return null;
  const r = TriggerData.safeParse(n.data);
  return r.success ? { type: r.data.type, config: r.data.config } : null;
}

export function nodeData<T = Record<string, unknown>>(n: GNode): T {
  const r = SCHEMAS[n.type].safeParse(n.data);
  return (r.success ? r.data : n.data) as T;
}

/** Does the graph have an approval step before this node? Used for the "a person decides" rules. */
export function hasApprovalBefore(g: Graph, nodeId: string): boolean {
  const back = new Map<string, string[]>();
  for (const e of g.edges) back.set(e.target, [...(back.get(e.target) ?? []), e.source]);
  const seen = new Set<string>();
  const stack = [...(back.get(nodeId) ?? [])];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const n = g.nodes.find((x) => x.id === id);
    if (n?.type === "approval") return true;
    stack.push(...(back.get(id) ?? []));
  }
  return false;
}

export interface GraphDiff {
  added: string[];
  removed: string[];
  changed: { id: string; fields: string[] }[];
  edgesAdded: number;
  edgesRemoved: number;
  summary: string;
}
export function diffGraphs(a: Graph, b: Graph): GraphDiff {
  const am = new Map(a.nodes.map((n) => [n.id, n]));
  const bm = new Map(b.nodes.map((n) => [n.id, n]));
  const added = [...bm.keys()].filter((k) => !am.has(k));
  const removed = [...am.keys()].filter((k) => !bm.has(k));
  const changed: GraphDiff["changed"] = [];
  for (const [id, n] of bm) {
    const o = am.get(id);
    if (!o) continue;
    const fields: string[] = [];
    if (o.type !== n.type) fields.push("type");
    if ((o.label ?? "") !== (n.label ?? "")) fields.push("label");
    const keys = new Set([...Object.keys(o.data), ...Object.keys(n.data)]);
    for (const k of keys)
      if (JSON.stringify(o.data[k]) !== JSON.stringify(n.data[k])) fields.push(k);
    if (fields.length) changed.push({ id, fields });
  }
  const key = (e: GEdge) => `${e.source}>${e.target}:${e.handle ?? ""}`;
  const ae = new Set(a.edges.map(key));
  const be = new Set(b.edges.map(key));
  const edgesAdded = [...be].filter((k) => !ae.has(k)).length;
  const edgesRemoved = [...ae].filter((k) => !be.has(k)).length;
  const bits = [
    added.length && `${added.length} step${added.length === 1 ? "" : "s"} added`,
    removed.length && `${removed.length} removed`,
    changed.length && `${changed.length} changed`,
    edgesAdded + edgesRemoved &&
      `${edgesAdded + edgesRemoved} connection${edgesAdded + edgesRemoved === 1 ? "" : "s"} changed`,
  ].filter(Boolean);
  return {
    added,
    removed,
    changed,
    edgesAdded,
    edgesRemoved,
    summary: bits.length ? bits.join(", ") : "No changes",
  };
}

/** Number of distinct "people at once" the graph could message, used for the publish warning. */
export const hasOutward = (g: Graph): boolean =>
  g.nodes.some(
    (n) =>
      n.type === "action" &&
      (OUTWARD_KINDS as readonly string[]).includes(String(n.data.kind ?? "")),
  );

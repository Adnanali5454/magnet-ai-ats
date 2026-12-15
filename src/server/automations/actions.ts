/**
 * Step executors: what an action, AI, map or sub-workflow node does. Everything that reaches outside Magnet goes through the effect ledger
 * and a stable key, and every executor honours `dryRun` (a rehearsal shows what would happen and changes nothing).
 * There is no executor that rejects, hires or sends an offer. Moving into an Offer or Hired stage needs a person's approval earlier in the run.
 */
import { and, asc, eq, gte, sql } from "drizzle-orm";
import { addTag, addToPool, createTask } from "../ats/crm";
import { assignApplication, moveApplication } from "../ats/applications";
import { runMatch } from "../ats/ai-panel";
import { AtsError } from "../ats/ctx";
import { runTask } from "../ai/gateway";
import {
  applications,
  automationVersions,
  automationWorkflows,
  jobStages,
  poolMembers,
  tasks,
} from "../db/schema";
import { runConnectorAction } from "../connectors/actions";
import { ConnectorError, buildContext } from "../connectors/instance";
import { createInterview } from "../interviews/service";
import { sendTeams } from "../notify/teams";
import { signStandardWebhook } from "../webhooks/signing";
import { safeRequest } from "../webhooks/ssrf";
import { renderString, resolveValue } from "./context";
import { claimEffect, finishEffect, sentSince } from "./effects";
import {
  hasApprovalBefore,
  nodeData,
  type ActionKind,
  type Graph,
  type WorkflowSettings,
} from "./graph";
import { getWorkflowMessenger } from "./messenger";
import { templateByKey } from "./message-templates";
import { createRun, kickRun } from "./runs";
import { automationScope, StepError, type StepCtx, type StepResult } from "./types";
import { waitUntil, zonedToUtc } from "./time";

type Exec = (s: StepCtx, d: Record<string, unknown>) => Promise<StepResult>;
const res = (s: StepCtx, v: unknown) => resolveValue(v, s.ctx);
const str = (s: StepCtx, v: unknown) => String(resolveValue(v, s.ctx) ?? "").trim();
const appId = (s: StepCtx) => (s.ctx.application as { id?: string } | undefined)?.id;
const candId = (s: StepCtx) => (s.ctx.candidate as { id?: string } | undefined)?.id;
const needApp = (s: StepCtx) => {
  const id = appId(s);
  if (!id)
    throw new StepError(
      "This step needs an application. Use a trigger that is about an application.",
    );
  return id;
};
const needCand = (s: StepCtx) => {
  const id = candId(s);
  if (!id)
    throw new StepError("This step needs a candidate. Use a trigger that is about a person.");
  return id;
};

/** Quiet hours: the clock time in tz is inside [start, end) (the window may cross midnight). Returns when it ends, or null. */
export function quietUntil(settings: WorkflowSettings, now: Date): Date | null {
  const q = settings.quietHours;
  if (!q) return null;
  const hm = new Intl.DateTimeFormat("en-GB", {
    timeZone: q.tz,
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
  }).format(now);
  const cur = Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const a = toMin(q.start);
  const b = toMin(q.end);
  const inside = a <= b ? cur >= a && cur < b : cur >= a || cur < b;
  return inside ? waitUntil({ untilTime: q.end, tz: q.tz }, now) : null;
}

const startOfDay = (now: Date, tz = "Asia/Kolkata") => {
  const ymd = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  return zonedToUtc(ymd, 0, 0, tz);
};

// ---- actions --------------------------------------------------------------------------------------------------------------------------------

const move_stage: Exec = async (s, d) => {
  const id = needApp(s);
  const want = str(s, d.stage).toLowerCase();
  const jobId = (s.ctx.application as { job_id?: string }).job_id!;
  const stages = await s.db
    .select()
    .from(jobStages)
    .where(eq(jobStages.jobId, jobId))
    .orderBy(asc(jobStages.position));
  const target = stages.find((x) => x.name.toLowerCase() === want);
  if (!target) throw new StepError(`This job has no stage called "${str(s, d.stage)}"`);
  if (["hired", "offer"].includes(target.kind)) {
    const approved = s.cursor.approved || (s.dryRun && hasApprovalBefore(s.graph, s.node.id));
    if (!approved)
      throw new StepError(
        `Moving into ${target.name} is a person's decision. Put an approval step before this one.`,
      );
  }
  const r = await moveApplication(s.actor, id, target.id, { dryRun: s.dryRun });
  if (!r.ok) throw new StepError(r.blockers?.join("; ") ?? "The move was refused");
  return {
    output: { from: r.from ?? null, to: r.to ?? target.name, dry_run: s.dryRun },
    would: s.dryRun,
  };
};

const assign: Exec = async (s, d) => {
  const id = needApp(s);
  const user = str(s, d.userId);
  if (!/^[0-9a-f-]{36}$/i.test(user)) throw new StepError("Pick a person to assign");
  if (!s.dryRun) await assignApplication(s.actor, id, user, true);
  return { output: { assigned_to: user }, would: s.dryRun };
};

const tag: Exec = async (s, d) => {
  const c = needCand(s);
  const name = str(s, d.tag);
  if (!s.dryRun) await addTag(s.actor, c, name);
  return { output: { tag: name }, would: s.dryRun };
};

const add_to_pool: Exec = async (s, d) => {
  const c = needCand(s);
  const pool = str(s, d.poolId);
  if (!s.dryRun) await addToPool(s.actor, pool, c, `Added by ${s.actor.label}`);
  return { output: { pool }, would: s.dryRun };
};

const create_task: Exec = async (s, d) => {
  const title = str(s, d.title);
  const c = candId(s);
  const a = appId(s);
  const due =
    typeof d.dueInHours === "number"
      ? new Date(s.now.getTime() + d.dueInHours * 3_600_000).toISOString()
      : undefined;
  if (s.dryRun) return { output: { would_create: title }, would: true };
  const claim = await claimEffect(s.db, {
    workspaceId: s.workspaceId,
    key: s.effectKey,
    kind: "db",
    workflowId: s.workflowId,
    runId: s.runId,
    nodeId: s.node.id,
    candidateId: c,
  });
  if (claim.state === "done") return { output: claim.result, effectKey: s.effectKey };
  if (claim.state === "unknown") {
    const [t] = await s.db
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(
          eq(tasks.workspaceId, s.workspaceId),
          eq(tasks.title, title),
          c ? eq(tasks.candidateId, c) : sql`true`,
          gte(tasks.createdAt, new Date(s.now.getTime() - 3_600_000)),
        ),
      );
    if (t) {
      await finishEffect(s.db, s.effectKey, "done", { task_id: t.id });
      return { output: { task_id: t.id, recovered: true }, effectKey: s.effectKey };
    }
  }
  const assignee = str(s, d.assigneeId);
  const t = await createTask(s.actor, {
    title,
    candidateId: c,
    applicationId: a,
    assigneeId: /^[0-9a-f-]{36}$/i.test(assignee) ? assignee : undefined,
    dueAt: due,
  });
  const out = { task_id: (t as { id?: string })?.id ?? null };
  await finishEffect(s.db, s.effectKey, "done", out);
  return { output: out, effectKey: s.effectKey };
};

const send_booking_link: Exec = async (s, d) => {
  const id = needApp(s);
  const people = (Array.isArray(d.interviewerIds) ? d.interviewerIds : [])
    .map((x) => str(s, x))
    .filter(Boolean);
  const r = await createInterview(s.actor, {
    application_id: id,
    mode: "self_schedule",
    type: (str(s, d.type) || "video") as never,
    participants: people.map((user_id) => ({ user_id, role: "panelist" as const, scores: true })),
    idempotency_key: s.effectKey.length >= 8 ? s.effectKey : `${s.effectKey}-key`,
    dry_run: s.dryRun,
  } as never);
  return {
    output: { interview_id: (r as { id?: string }).id ?? null, dry_run: s.dryRun },
    would: s.dryRun,
    effectKey: s.effectKey,
  };
};

const run_ai_screen: Exec = async (s) => {
  const id = needApp(s);
  if (s.dryRun) return { output: { would_score: id }, would: true };
  const claim = await claimEffect(s.db, {
    workspaceId: s.workspaceId,
    key: s.effectKey,
    kind: "ai",
    workflowId: s.workflowId,
    runId: s.runId,
    nodeId: s.node.id,
    candidateId: candId(s),
  });
  if (claim.state === "done") return { output: claim.result, effectKey: s.effectKey };
  try {
    await runMatch(s.actor, id);
  } catch (e) {
    if (e instanceof AtsError) throw new StepError(e.message);
    throw e;
  }
  const [a] = await s.db
    .select({ score: applications.matchScore })
    .from(applications)
    .where(eq(applications.id, id));
  const out = { score: a?.score === null || a?.score === undefined ? null : Number(a.score) };
  await finishEffect(s.db, s.effectKey, "done", out);
  return { output: out, vars: { score: out.score }, effectKey: s.effectKey };
};

async function audience(s: StepCtx, d: Record<string, unknown>): Promise<string[]> {
  const a = (d.audience ?? { kind: "subject" }) as { kind: string; id?: string };
  if (a.kind === "pool" && a.id) {
    const rows = await s.db
      .select({ c: poolMembers.candidateId })
      .from(poolMembers)
      .where(eq(poolMembers.poolId, str(s, a.id)));
    return rows.map((r) => r.c);
  }
  if (a.kind === "stage" && a.id) {
    const jobId = (s.ctx.application as { job_id?: string } | undefined)?.job_id;
    const rows = await s.db
      .select({ c: applications.candidateId })
      .from(applications)
      .innerJoin(jobStages, eq(jobStages.id, applications.stageId))
      .where(
        and(
          eq(applications.workspaceId, s.workspaceId),
          eq(applications.status, "active"),
          sql`lower(${jobStages.name}) = ${str(s, a.id).toLowerCase()}`,
          jobId ? eq(applications.jobId, jobId) : sql`true`,
        ),
      );
    return rows.map((r) => r.c);
  }
  return [needCand(s)];
}

const send_message: Exec = async (s, d) => {
  const channel = (d.channel as "email" | "whatsapp" | "sms") ?? "email";
  const t = templateByKey(d.templateKey as string | undefined);
  const subjectRaw = String(d.subject ?? t?.subject ?? "");
  const bodyRaw = String(d.body ?? t?.body ?? "");
  if (!bodyRaw.trim()) throw new StepError("Write the message or choose a template");
  const missing: string[] = [];
  const render = (x: string) => {
    const m: string[] = [];
    const out = renderString(x, s.ctx, m);
    missing.push(...m);
    return out;
  };
  const subject = render(subjectRaw);
  const body = render(bodyRaw);
  const ids = [...new Set(await audience(s, d))];
  if (s.dryRun)
    return {
      output: {
        would_send_to: ids.length,
        channel,
        subject,
        body_preview: body.slice(0, 200),
        template: t?.key ?? "custom",
        missing_values: [...new Set(missing)],
      },
      would: true,
    };
  if (
    ids.length > s.settings.bulkApprovalThreshold &&
    !s.cursor.approved &&
    !hasApprovalBefore(s.graph, s.node.id)
  )
    return {
      output: { waiting_for: "approval", recipients: ids.length },
      approval: {
        title: `This workflow wants to message ${ids.length} people. Please check it first.`,
        implicit: true,
      },
    };
  const quiet = quietUntil(s.settings, s.now);
  if (quiet)
    return {
      output: { deferred: "quiet hours" },
      defer: { until: quiet, reason: "Quiet hours: waiting until they end" },
    };
  const today = await sentSince(s.db, s.workflowId, startOfDay(s.now, s.settings.quietHours?.tz));
  if (s.settings.dailySendCap === 0) throw new StepError("This workflow has a daily send cap of 0");
  if (today + ids.length > s.settings.dailySendCap)
    return {
      output: { deferred: "daily cap", sent_today: today },
      defer: {
        until: waitUntil(
          { untilTime: "00:05", tz: s.settings.quietHours?.tz ?? "Asia/Kolkata" },
          s.now,
        ),
        reason: `Daily send cap of ${s.settings.dailySendCap} reached: waiting for tomorrow`,
      },
    };
  const messenger = getWorkflowMessenger();
  const counts: Record<string, number> = {
    sent: 0,
    suppressed: 0,
    no_consent: 0,
    no_address: 0,
    do_not_contact: 0,
  };
  for (const id of ids) {
    const key = `${s.effectKey}:${id}`;
    const claim = await claimEffect(s.db, {
      workspaceId: s.workspaceId,
      key,
      kind: "send_message",
      workflowId: s.workflowId,
      runId: s.runId,
      nodeId: s.node.id,
      candidateId: id,
      channel,
    });
    if (claim.state === "done") {
      counts[(claim.result as { status?: string })?.status ?? "sent"] =
        (counts[(claim.result as { status?: string })?.status ?? "sent"] ?? 0) + 1;
      continue;
    }
    if (claim.state === "unknown" && (await messenger.wasSent(key))) {
      await finishEffect(s.db, key, "done", { status: "sent", recovered: true });
      counts.sent++;
      continue;
    }
    try {
      const r = await messenger.send(s.db, {
        workspaceId: s.workspaceId,
        candidateId: id,
        channel,
        subject,
        body,
        template: t?.key ?? "workflow",
        idempotencyKey: key,
      });
      await finishEffect(s.db, key, "done", { status: r.status });
      counts[r.status] = (counts[r.status] ?? 0) + 1;
    } catch (e) {
      await finishEffect(s.db, key, "failed", { error: String(e).slice(0, 200) });
      throw new StepError(e instanceof Error ? e.message : String(e), true);
    }
  }
  return {
    output: { recipients: ids.length, ...counts, channel, template: t?.key ?? "custom" },
    effectKey: s.effectKey,
  };
};

const post_teams: Exec = async (s, d) => {
  const msg = {
    target: (d.target as "ops" | "group" | "person") ?? "ops",
    recipient: d.userEmail ? str(s, d.userEmail) : undefined,
    chat: d.chatId ? str(s, d.chatId) : undefined,
    title: str(s, d.title) || "Magnet",
    text: renderString(String(d.text ?? ""), s.ctx),
  };
  if (s.dryRun)
    return { output: { would_post: msg.target, preview: msg.text.slice(0, 200) }, would: true };
  const claim = await claimEffect(s.db, {
    workspaceId: s.workspaceId,
    key: s.effectKey,
    kind: "teams",
    workflowId: s.workflowId,
    runId: s.runId,
    nodeId: s.node.id,
    candidateId: candId(s),
  });
  if (claim.state === "done") return { output: claim.result, effectKey: s.effectKey };
  const r = await sendTeams(s.db, s.workspaceId, msg);
  if (!r.delivered) {
    await finishEffect(s.db, s.effectKey, "failed", r);
    throw new StepError(r.reason ?? "Teams did not take the message", true);
  }
  await finishEffect(s.db, s.effectKey, "done", { delivered: true, target: msg.target });
  return { output: { delivered: true, target: msg.target }, effectKey: s.effectKey };
};

const call_webhook: Exec = async (s, d) => {
  const url = str(s, d.url);
  const method = String(d.method ?? "POST");
  const raw = renderString(String(d.body ?? ""), s.ctx);
  let body: string;
  try {
    body = raw.trim()
      ? JSON.stringify(JSON.parse(raw))
      : JSON.stringify({
          workflow_id: s.workflowId,
          run_id: s.runId,
          candidate_id: candId(s) ?? null,
          application_id: appId(s) ?? null,
        });
  } catch {
    throw new StepError("The body is not valid JSON after the values were filled in");
  }
  if (s.dryRun)
    return {
      output: { would_call: `${method} ${url}`, body_preview: body.slice(0, 300) },
      would: true,
    };
  const claim = await claimEffect(s.db, {
    workspaceId: s.workspaceId,
    key: s.effectKey,
    kind: "webhook",
    workflowId: s.workflowId,
    runId: s.runId,
    nodeId: s.node.id,
    candidateId: candId(s),
  });
  if (claim.state === "done") return { output: claim.result, effectKey: s.effectKey };
  const cc = await buildContext(s.db, s.workspaceId, "custom_webhook");
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "user-agent": "Magnet-Workflows/1",
    "idempotency-key": s.effectKey,
  };
  if (cc.credentials.signing_secret)
    Object.assign(
      headers,
      signStandardWebhook(
        cc.credentials.signing_secret,
        s.effectKey,
        Math.floor(Date.now() / 1000),
        body,
      ),
    );
  let r;
  try {
    r = await safeRequest(url, { method, headers, body, timeoutMs: 10_000 });
  } catch (e) {
    await finishEffect(s.db, s.effectKey, "failed", { error: String(e).slice(0, 200) });
    throw new StepError(
      e instanceof Error ? e.message : "The call failed",
      !/blocked|not allowed|https|private/i.test(String(e)),
    );
  }
  if (r.status >= 500 || r.status === 429) {
    await finishEffect(s.db, s.effectKey, "failed", { status: r.status });
    throw new StepError(`The receiver answered HTTP ${r.status}`, true);
  }
  if (r.status >= 400) {
    await finishEffect(s.db, s.effectKey, "done", { status: r.status });
    throw new StepError(`The receiver refused the call (HTTP ${r.status})`);
  }
  const out = { status: r.status };
  await finishEffect(s.db, s.effectKey, "done", out);
  return { output: out, effectKey: s.effectKey };
};

async function viaConnector(
  s: StepCtx,
  connector: string,
  action: string,
  input: Record<string, unknown>,
): Promise<StepResult> {
  if (s.dryRun) {
    try {
      const out = await runConnectorAction(s.db, s.workspaceId, connector, action, input, {
        dryRun: true,
        label: s.actor.label,
      });
      return { output: { dry_run: true, result: out }, would: true };
    } catch (e) {
      if (e instanceof ConnectorError) return { output: { would_fail: e.message }, would: true };
      throw e;
    }
  }
  const claim = await claimEffect(s.db, {
    workspaceId: s.workspaceId,
    key: s.effectKey,
    kind: "connector",
    workflowId: s.workflowId,
    runId: s.runId,
    nodeId: s.node.id,
    candidateId: candId(s),
  });
  if (claim.state === "done") return { output: claim.result, effectKey: s.effectKey };
  try {
    const out = await runConnectorAction(
      s.db,
      s.workspaceId,
      connector,
      action,
      { ...input, idempotency_key: s.effectKey },
      { dryRun: false, label: s.actor.label },
    );
    await finishEffect(s.db, s.effectKey, "done", out);
    return { output: out, effectKey: s.effectKey };
  } catch (e) {
    await finishEffect(s.db, s.effectKey, "failed", { error: String(e).slice(0, 200) });
    if (e instanceof ConnectorError) throw new StepError(e.message, e.status >= 500);
    throw new StepError(e instanceof Error ? e.message : String(e), true);
  }
}

const connector: Exec = (s, d) =>
  viaConnector(
    s,
    String(d.connector),
    String(d.action),
    resolveValue(d.input ?? {}, s.ctx) as Record<string, unknown>,
  );

const mailchimp_add: Exec = (s, d) =>
  viaConnector(s, "mailchimp", "add_member", {
    audienceId: str(s, d.audienceId),
    candidateId: needCand(s),
    tags: (d.tags as string[]) ?? [],
  });

export const ACTIONS: Record<ActionKind, Exec> = {
  move_stage,
  assign,
  tag,
  add_to_pool,
  send_message,
  post_teams,
  create_task,
  send_booking_link,
  run_ai_screen,
  call_webhook,
  connector,
  mailchimp_add,
};

// ---- other executors -------------------------------------------------------------------------------------------------------------------------

const action: Exec = async (s) => {
  const d = nodeData<Record<string, unknown>>(s.node);
  const fn = ACTIONS[d.kind as ActionKind];
  if (!fn) throw new StepError(`Unknown action ${String(d.kind)}`);
  return fn(s, d);
};

const ai: Exec = async (s, d) => {
  const text =
    renderString(String(d.input ?? ""), s.ctx) ||
    JSON.stringify({ candidate: s.ctx.candidate, application: s.ctx.application });
  const { output, meta } = await runTask(
    { db: s.db, workspaceId: s.workspaceId },
    "workflow_step" as never,
    {
      mode: d.mode,
      instruction: renderString(String(d.prompt ?? ""), s.ctx),
      text,
      labels: d.labels ?? [],
      fields: d.fields ?? [],
    } as never,
  );
  const o = output as {
    label: string | null;
    score: number | null;
    fields: { key: string; value: string }[];
    text: string;
  };
  const value = {
    label: o.label,
    score: o.score,
    text: o.text,
    fields: Object.fromEntries(o.fields.map((f) => [f.key, f.value])),
  };
  const key = String(d.saveAs || "ai");
  return {
    output: { ...value, model: meta.model, mock: meta.mock },
    vars: { [key]: value },
    would: false,
  };
};

const map: Exec = async (s, d) => {
  const vars: Record<string, unknown> = {};
  for (const v of d.values as { key: string; value: string }[]) {
    vars[v.key] = resolveValue(v.value, { ...s.ctx, vars: { ...(s.ctx.vars as object), ...vars } });
  }
  return { output: vars, vars };
};

const subworkflow: Exec = async (s, d) => {
  const id = String(d.workflowId);
  const scope = automationScope.getStore();
  if (id === s.workflowId || scope?.chain.includes(id))
    throw new StepError("A workflow cannot call itself or one of its callers");
  const [wf] = await s.db
    .select()
    .from(automationWorkflows)
    .where(and(eq(automationWorkflows.id, id), eq(automationWorkflows.workspaceId, s.workspaceId)));
  if (!wf?.publishedVersionId) throw new StepError("The called workflow is not published");
  if (s.dryRun) return { output: { would_call: wf.name }, would: true };
  if (wf.status !== "on" || wf.killed) throw new StepError(`"${wf.name}" is switched off`);
  const [ver] = await s.db
    .select()
    .from(automationVersions)
    .where(eq(automationVersions.id, wf.publishedVersionId));
  const depth = (scope?.depth ?? 0) + 1;
  if (depth > 4) throw new StepError("Workflows called too deep");
  const created = await createRun(s.db, {
    workflow: wf,
    version: ver,
    graph: ver.graph as Graph,
    triggerType: "subworkflow",
    idempotencyKey: `sub:${s.effectKey}`,
    input: (s.ctx.trigger as Record<string, unknown>) ?? {},
    subject: { applicationId: appId(s) ?? null, candidateId: candId(s) ?? null },
    depth,
    chain: [...(scope?.chain ?? []), s.workflowId],
    parentRunId: s.runId,
  });
  if (created.created) await kickRun(created.id);
  return { output: { child_run_id: created.id, workflow: wf.name }, effectKey: s.effectKey };
};

export const EXECUTORS = { action, ai, map, subworkflow } as Record<string, Exec>;

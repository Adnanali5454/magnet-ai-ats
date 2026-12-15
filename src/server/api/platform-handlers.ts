/** Admin API for the queue (Settings > Jobs) and the AI gateway (Settings > AI). Plain Request -> Response so tests can call them. */
import { desc, gte, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../db/client";
import { aiCalls } from "../db/schema";
import { spentThisMonth, monthStart } from "../ai/budget";
import {
  AiConfigSchema,
  DEFAULT_MODELS,
  getAiConfig,
  resolveProvider,
  saveAiConfig,
} from "../ai/config";
import { AiError } from "../ai/errors";
import { runTask } from "../ai/gateway";
import { listPrompts } from "../ai/prompts";
import { AI_TASKS } from "../ai/types";
import {
  cancelJob,
  failedJobs,
  overview,
  retryDeadJob,
  runHistory,
  runNow,
  waitingJobs,
} from "../queue/admin";
import { startBoss, startedBoss } from "../queue/boss";
import { registerBuiltinJobs } from "../queue/jobs";
import { writeAudit } from "../services/audit";
import { clientIp, currentUser, json, sameOrigin, type SessionUser } from "./http";
import { can } from "@/lib/roles";

type Gate = { user: SessionUser } | { response: Response };

async function adminGate(request: Request, write: boolean): Promise<Gate> {
  const user = await currentUser(request);
  if (!user) return { response: json({ error: "Not signed in" }, { status: 401 }) };
  if (!can(user.roles, "settings.manage"))
    return { response: json({ error: "Only a Magnet admin can do this" }, { status: 403 }) };
  if (write && !sameOrigin(request))
    return { response: json({ error: "Request origin not allowed" }, { status: 403 }) };
  return { user };
}

function fail(e: unknown): Response {
  if (e instanceof AiError)
    return json(
      { error: e.message, code: e.code },
      { status: e.code === "budget_exceeded" ? 402 : 502 },
    );
  if (e instanceof z.ZodError)
    return json({ error: "Check the values you entered" }, { status: 400 });
  return json({ error: e instanceof Error ? e.message : "Something went wrong" }, { status: 400 });
}

async function boss() {
  registerBuiltinJobs();
  return startedBoss() ?? (await startBoss("web"));
}

const idBody = z.object({ queue: z.string().min(1).max(80), id: z.string().uuid() });

export async function queueApi(request: Request, rest: string): Promise<Response> {
  const write = request.method !== "GET";
  const gate = await adminGate(request, write);
  if ("response" in gate) return gate.response;
  const { user } = gate;
  const url = new URL(request.url);
  try {
    const db = getDb();
    const b = await boss();
    if (!write) {
      if (rest === "overview") return json(await overview(db, b));
      if (rest === "failed")
        return json({ jobs: await failedJobs(b, url.searchParams.get("queue") ?? undefined) });
      if (rest === "waiting")
        return json({ jobs: await waitingJobs(b, url.searchParams.get("queue") ?? "") });
      if (rest === "runs")
        return json({ runs: await runHistory(db, url.searchParams.get("name") ?? undefined, 50) });
      return json({ error: "Not found" }, { status: 404 });
    }
    const body = await request.json().catch(() => null);
    const audit = (action: string, after: object) =>
      writeAudit(db, {
        workspaceId: user.workspaceId,
        actorUserId: user.id,
        actorLabel: user.email,
        action,
        entityType: "job",
        after,
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent"),
      });
    if (rest === "run-now") {
      const { name } = z.object({ name: z.string().min(1).max(80) }).parse(body);
      const id = await runNow(b, name);
      await audit("jobs.run_now", { name });
      return json({ ok: true, id });
    }
    if (rest === "retry") {
      const { queue, id } = idBody.parse(body);
      const newId = await retryDeadJob(b, queue, id);
      await audit("jobs.retry", { queue });
      return json({ ok: true, id: newId });
    }
    if (rest === "cancel") {
      const { queue, id } = idBody.parse(body);
      await cancelJob(b, queue, id);
      await audit("jobs.cancel", { queue });
      return json({ ok: true });
    }
    return json({ error: "Not found" }, { status: 404 });
  } catch (e) {
    return fail(e);
  }
}

const SAMPLE_TEXT =
  "Asha Rao joined as a backend engineer and works with SQL and Postgres. She mentors two juniors and leads the weekly review.";

export async function aiApi(request: Request, rest: string): Promise<Response> {
  const write = request.method !== "GET";
  const gate = await adminGate(request, write);
  if ("response" in gate) return gate.response;
  const { user } = gate;
  const db = getDb();
  try {
    if (rest === "settings" && request.method === "GET") {
      const config = await getAiConfig(db, user.workspaceId);
      const status = resolveProvider(config);
      const spent = await spentThisMonth(db, user.workspaceId);
      const byTask = await db
        .select({
          task: aiCalls.task,
          calls: sql<number>`count(*)::int`,
          costUsd: sql<string>`coalesce(sum(${aiCalls.costUsd}),0)`,
          cacheHits: sql<number>`count(*) filter (where ${aiCalls.cacheHit})::int`,
          avgLatencyMs: sql<number>`coalesce(avg(${aiCalls.latencyMs}),0)::int`,
        })
        .from(aiCalls)
        .where(gte(aiCalls.createdAt, monthStart()))
        .groupBy(aiCalls.task);
      const recent = await db.select().from(aiCalls).orderBy(desc(aiCalls.createdAt)).limit(10);
      return json({
        config,
        tasks: AI_TASKS,
        defaults: DEFAULT_MODELS,
        prompts: listPrompts(),
        provider: { label: status.label, mock: status.mock, keySet: status.keySet },
        usage: {
          spentUsd: spent,
          budgetUsd: config.budgetUsdMonth,
          percent:
            config.budgetUsdMonth > 0 ? Math.round((spent / config.budgetUsdMonth) * 100) : null,
          byTask: byTask.map((r) => ({ ...r, costUsd: Number(r.costUsd) })),
        },
        recent: recent.map((r) => ({
          id: r.id,
          task: r.task,
          model: r.model,
          status: r.status,
          costUsd: Number(r.costUsd),
          latencyMs: r.latencyMs,
          cacheHit: r.cacheHit,
          at: r.createdAt.toISOString(),
        })),
      });
    }
    if (rest === "settings" && request.method === "PUT") {
      const config = AiConfigSchema.parse(await request.json().catch(() => null));
      const full = { ...config, models: { ...DEFAULT_MODELS[config.provider], ...config.models } };
      await saveAiConfig(db, user.workspaceId, full, user.id);
      await writeAudit(db, {
        workspaceId: user.workspaceId,
        actorUserId: user.id,
        actorLabel: user.email,
        action: "ai.settings_changed",
        entityType: "settings",
        after: {
          provider: full.provider,
          budgetUsdMonth: full.budgetUsdMonth,
          models: full.models,
        },
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent"),
      });
      return json({ ok: true });
    }
    if (rest === "test" && request.method === "POST") {
      const r = await runTask(
        { db, workspaceId: user.workspaceId, userId: user.id },
        "summarise",
        { text: SAMPLE_TEXT, purpose: "a settings test" },
        { bypassCache: true },
      );
      return json({ ok: true, output: r.output, meta: r.meta });
    }
    return json({ error: "Not found" }, { status: 404 });
  } catch (e) {
    return fail(e);
  }
}

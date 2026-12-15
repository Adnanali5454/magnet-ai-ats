/* eslint-disable @typescript-eslint/no-explicit-any */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { cookieFor } from "../helpers/as-user";
import { makeFixtures } from "../helpers/search-fixtures";
import { makeActors, openJob, stageByName } from "../ats/_kit";
import * as A from "../../src/server/ats/applications";
import * as C from "../../src/server/ats/candidates";
import type { Actor } from "../../src/server/ats/ctx";
import { handleMcpRequest } from "../../src/server/mcp/http";
import { listStaticTools } from "../../src/server/mcp/registry";
import { createApiKey } from "../../src/server/rest/keys";
import { resetRateLimits } from "../../src/server/rest/limits";
import { buildOpenApi } from "../../src/server/rest/openapi";
import { handleApiV1, handleAppApi } from "../../src/server/rest/router";
import { backfill } from "../../src/server/search/embed";

const t = setupTestDb("search_api");
let P: Record<string, Actor>;
const keys: Record<string, string> = {};
let job: Awaited<ReturnType<typeof openJob>>;
let id = 0;

beforeAll(async () => {
  P = await makeActors(t);
  for (const k of ["admin", "recruiter", "viewer", "interviewer"] as const)
    keys[k] = (
      await createApiKey(
        t.db,
        t.workspaceId,
        { userId: P[k].userId!, label: k },
        { name: `${k} rw`, scopes: ["read", "write"], rateLimitPerMin: 100000 },
      )
    ).plaintext;
  for (const [i, f] of makeFixtures(4).entries())
    await C.createCandidate(P.admin, {
      fullName: f.fullName,
      email: f.email,
      headline: f.headline,
      currentTitle: f.currentTitle,
      currentCompany: f.currentCompany,
      city: f.city,
      skills: f.skills,
      totalExperienceMonths: f.totalExperienceMonths,
      noticePeriodDays: f.noticePeriodDays,
      consent: i % 2 === 0 ? { purpose: "talent_pool" } : undefined,
      allowDuplicate: true,
    });
  await backfill(t.db, t.workspaceId, 500);
  job = await openJob(P.recruiter, {
    title: "Frontend Engineer",
    skillsMust: ["react", "typescript"],
    pipelineTemplate: "tech",
  });
});

const v1 = async (key: string, method: string, path: string, body?: unknown) => {
  resetRateLimits();
  const res = await handleApiV1(
    new Request(`http://localhost:4100/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, body: (await res.json()) as any };
};
const mcp = async (key: string, name: string, args: unknown = {}) => {
  resetRateLimits();
  const res = await handleMcpRequest(
    new Request("http://localhost:4100/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++id,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
  );
  const text = await res.text();
  const data = text.includes("data:")
    ? text
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5))
        .pop()!
    : text;
  const b = JSON.parse(data);
  return { isError: !!b.result?.isError, out: b.result?.content?.[0]?.text as string };
};

describe("REST", () => {
  it("search with filters and reasons", async () => {
    const r = await v1(
      keys.recruiter,
      "GET",
      "/search/candidates?q=react%20developer&limit=5&skills=react&city=Pune",
    );
    expect(r.status).toBe(200);
    expect(r.body.data.meta.mode).toBe("hybrid");
    expect(r.body.data.data.every((x: any) => x.skills.includes("react"))).toBe(true);
    const bad = await v1(keys.recruiter, "GET", "/search/candidates?consent=nope");
    expect(bad.status).toBe(400);
  });
  it("rediscovery lists, previews and adds; a viewer key cannot add", async () => {
    const list = await v1(keys.recruiter, "GET", `/jobs/${job.id}/rediscover?limit=5`);
    expect(list.status).toBe(200);
    expect(list.body.data.data.length).toBeGreaterThan(0);
    const ids = list.body.data.data.slice(0, 2).map((x: any) => x.id);
    const dry = await v1(keys.recruiter, "POST", `/jobs/${job.id}/rediscover/add`, {
      candidate_ids: ids,
      dry_run: true,
    });
    expect(dry.body.data).toMatchObject({ dry_run: true, added: 2 });
    const bad = await v1(keys.viewer, "POST", `/jobs/${job.id}/rediscover/add`, {
      candidate_ids: ids,
    });
    expect(bad.status).toBe(403);
    const go = await v1(keys.recruiter, "POST", `/jobs/${job.id}/rediscover/add`, {
      candidate_ids: ids,
    });
    expect(go.body.data.added).toBe(2);
    const piped = await v1(keys.recruiter, "GET", `/applications?job_id=${job.id}`);
    expect(JSON.stringify(piped.body)).toContain("Rediscovery");
  });
  it("Ask Magnet over REST: ask, card, confirm; private history; settings are admin only", async () => {
    const first = (await v1(keys.recruiter, "GET", `/jobs/${job.id}/rediscover?limit=2`)).body.data
      .data[0];
    await A.addApplication(P.recruiter, { candidateId: first.id, jobId: job.id }).catch(
      () => undefined,
    );
    const q = await v1(keys.recruiter, "POST", "/ask/messages", {
      message: "How many candidates are in Applied for each open job?",
    });
    expect(q.status).toBe(200);
    expect(q.body.data.message.text).toMatch(/Applied/);
    const convId = q.body.data.conversation_id;
    expect((await v1(keys.recruiter, "GET", `/ask/conversations/${convId}`)).status).toBe(200);
    expect((await v1(keys.admin, "GET", `/ask/conversations/${convId}`)).status).toBe(404);
    expect((await v1(keys.admin, "DELETE", `/ask/conversations/${convId}`)).status).toBe(404);
    const list = await v1(keys.admin, "GET", "/ask/conversations");
    expect(JSON.stringify(list.body)).not.toContain(convId);
    expect((await v1(keys.recruiter, "PUT", "/ask/config", { enabled: false })).status).toBe(403);
    const cfg = await v1(keys.admin, "PUT", "/ask/config", {
      per_minute: 50,
      disabled_tools: ["analytics_sources"],
      model: "gpt-4.1-mini",
    });
    expect(cfg.status).toBe(200);
    const read = await v1(keys.recruiter, "GET", "/ask/config");
    expect(read.body.data.tools.find((x: any) => x.name === "analytics_sources").enabled).toBe(
      false,
    );
    expect(read.body.data.mock).toBe(true);
    expect(
      (await v1(keys.admin, "PUT", "/ask/config", { disabled_tools: ["drop_everything"] })).status,
    ).toBe(400);
    await v1(keys.admin, "PUT", "/ask/config", { disabled_tools: [] });
    // confirm flow through REST
    const s2 = await stageByName(P.recruiter, job.id, "Screen");
    void s2;
    const move = await v1(keys.recruiter, "POST", "/ask/messages", {
      message: "move these to Screen",
      context: {
        kind: "job",
        id: job.id,
        selected_application_ids: [
          (await A.queryApplications(P.recruiter, { jobId: job.id, limit: 5 })).data[0].id,
        ],
      },
    });
    const card = move.body.data.message.meta.card;
    expect(card.title).toMatch(/Move 1 candidate to Screen/);
    // API keys and agents can never confirm or cancel (403, even the card's owner); a web session can
    for (const k of ["interviewer", "recruiter", "admin"] as const) {
      const denied = await v1(keys[k], "POST", `/ask/actions/${card.pending_id}/confirm`, {});
      expect(denied.status).toBe(403);
      expect(denied.body.error.message).toMatch(/web app/);
    }
    expect(
      (await v1(keys.recruiter, "POST", `/ask/actions/${card.pending_id}/cancel`, {})).status,
    ).toBe(403);
    const web = async (email: string, role: any, verb: string) =>
      handleAppApi(
        new Request(`http://localhost:4100/api/app/ask/actions/${card.pending_id}/${verb}`, {
          method: "POST",
          headers: {
            cookie: await cookieFor(email, role),
            "content-type": "application/json",
            origin: "http://localhost:4100",
          },
          body: "{}",
        }),
      );
    // someone else's session still cannot see the card
    expect((await web("ivan.interviewer@example.test", "interviewer", "confirm")).status).toBe(404);
    const okRes = await web("rohan.recruiter@example.test", "recruiter", "confirm");
    expect(okRes.status).toBe(200);
    const ok = { body: await okRes.json() } as any;
    expect(ok.body.data.status).toBe("executed");
    const wipe = await v1(keys.recruiter, "DELETE", "/ask/conversations");
    expect(wipe.body.data.deleted).toBeGreaterThanOrEqual(2);
  });
  it("analytics and AI usage routes", async () => {
    expect((await v1(keys.recruiter, "GET", "/analytics/stage-counts?stage=Applied")).status).toBe(
      200,
    );
    expect((await v1(keys.recruiter, "GET", "/analytics/stuck?days=1")).status).toBe(200);
    expect(
      (await v1(keys.recruiter, "GET", `/analytics/funnel?job_id=${job.id}`)).body.data.totals
        .total,
    ).toBeGreaterThan(0);
    expect((await v1(keys.recruiter, "GET", "/analytics/sources")).status).toBe(200);
    expect((await v1(keys.interviewer, "GET", "/analytics/sources")).status).toBe(403);
    expect(
      (await v1(keys.admin, "GET", "/ai-usage/summary")).body.data.totals.calls,
    ).toBeGreaterThan(0);
    expect((await v1(keys.recruiter, "GET", "/ai-usage/summary")).status).toBe(403);
    const exp = await v1(keys.admin, "GET", "/ai-usage/export");
    expect(exp.body.data.csv.split("\n")[0]).toContain("cost_usd");
  });
  it("OpenAPI lists the new endpoints", () => {
    const paths = Object.keys(buildOpenApi().paths as object);
    for (const p of [
      "/search/candidates",
      "/jobs/{id}/rediscover",
      "/jobs/{id}/rediscover/add",
      "/ask/messages",
      "/ask/actions/{id}/confirm",
      "/ai-usage/summary",
    ])
      expect(paths).toContain(p);
  });
});

describe("MCP", () => {
  it("search, rediscovery with dry run, privacy of conversations", async () => {
    const s = await mcp(keys.recruiter, "search_candidates", { q: "react developer", limit: 3 });
    expect(JSON.parse(s.out).data.length).toBe(3);
    const r = JSON.parse(
      (await mcp(keys.recruiter, "rediscover_for_job", { job_id: job.id, limit: 3 })).out,
    );
    const ids = r.data.map((x: any) => x.id);
    const dry = JSON.parse(
      (await mcp(keys.recruiter, "rediscovery_add_to_job", { job_id: job.id, candidate_ids: ids }))
        .out,
    );
    expect(dry.dry_run).toBe(true);
    expect(
      (
        await mcp(keys.viewer, "rediscovery_add_to_job", {
          job_id: job.id,
          candidate_ids: ids,
          dry_run: false,
        })
      ).isError,
    ).toBe(true);
    const dryAsk = JSON.parse(
      (await mcp(keys.recruiter, "ask_magnet_ask", { question: "show me stuck candidates" })).out,
    );
    expect(dryAsk.dry_run).toBe(true);
    const ask = JSON.parse(
      (
        await mcp(keys.recruiter, "ask_magnet_ask", {
          question: "show me stuck candidates",
          dry_run: false,
        })
      ).out,
    );
    const own = JSON.parse((await mcp(keys.recruiter, "ask_magnet_conversations")).out);
    expect(own.conversations.map((c: any) => c.id)).toContain(ask.conversation_id);
    const adminList = JSON.parse((await mcp(keys.admin, "ask_magnet_conversations")).out);
    expect(adminList.conversations.map((c: any) => c.id)).not.toContain(ask.conversation_id);
    expect(
      (await mcp(keys.admin, "ask_magnet_conversation_get", { id: ask.conversation_id })).isError,
    ).toBe(true);
    expect(
      (
        await mcp(keys.admin, "ask_magnet_conversation_delete", {
          id: ask.conversation_id,
          dry_run: false,
        })
      ).isError,
    ).toBe(true);
    const del = JSON.parse(
      (await mcp(keys.recruiter, "ask_magnet_conversation_delete", { id: ask.conversation_id }))
        .out,
    );
    expect(del.dry_run).toBe(true);
    expect((await mcp(keys.recruiter, "ai_usage_summary")).isError).toBe(true);
    expect((await mcp(keys.admin, "ai_usage_summary")).isError).toBe(false);
  });
  it("ask_magnet_ask is a write-scope tool", () => {
    const tool = listStaticTools().find((x) => x.name === "ask_magnet_ask")!;
    expect(tool.scope).toBe("magnet:write");
    expect(tool.readOnly).toBeFalsy();
    expect(Object.keys(tool.input!.shape)).toContain("dry_run");
    // there is no MCP tool that confirms or cancels a card
    expect(listStaticTools().some((x) => /confirm|cancel/.test(x.name) && x.group === "ask")).toBe(
      false,
    );
  });
  it("every new tool is documented, write tools take dry_run", () => {
    const docs = readFileSync("docs/mcp-tools/search.md", "utf8");
    const mine = listStaticTools().filter(
      (x) => ["search", "ask"].includes(x.group) || /^(analytics_|ai_usage)/.test(x.name),
    );
    expect(mine.length).toBeGreaterThanOrEqual(14);
    for (const tool of mine) expect(docs, tool.name).toContain(`\`${tool.name}\``);
    for (const tool of mine.filter((x) => x.scope === "magnet:write"))
      expect(Object.keys(tool.input!.shape), tool.name).toContain("dry_run");
  });
});

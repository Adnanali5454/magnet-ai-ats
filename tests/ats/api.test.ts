/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { cookieFor } from "../helpers/as-user";
import { handleApiV1, handleAppApi } from "../../src/server/rest/router";
import { handleMcpRequest } from "../../src/server/mcp/http";
import { createApiKey } from "../../src/server/rest/keys";
import { resetRateLimits } from "../../src/server/rest/limits";
import { listStaticTools } from "../../src/server/mcp/registry";
import { buildOpenApi } from "../../src/server/rest/openapi";
import { approvedRubric } from "../helpers/screening-kit";
import { makeActors } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";
import { readFileSync } from "node:fs";

const t = setupTestDb("ats");
let P: Record<string, Actor>;
const keys: Record<string, string> = {};
let id = 0;

beforeAll(async () => {
  P = await makeActors(t);
  for (const k of ["admin", "recruiter", "viewer", "interviewer", "agency"] as const)
    keys[k] = (
      await createApiKey(
        t.db,
        t.workspaceId,
        { userId: P[k].userId!, label: k },
        { name: `${k} rw`, scopes: ["read", "write"], rateLimitPerMin: 100000 },
      )
    ).plaintext;
  keys.viewerRead = (
    await createApiKey(
      t.db,
      t.workspaceId,
      { userId: P.viewer.userId!, label: "v" },
      { name: "viewer ro", scopes: ["read"], rateLimitPerMin: 100000 },
    )
  ).plaintext;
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

describe("REST /api/v1: create a job, add a candidate, move through stages", () => {
  let jobId = "",
    candId = "",
    appId = "";
  it("job -> approve description -> publish", async () => {
    const j = await v1(keys.recruiter, "POST", "/jobs", {
      title: "Event Producer",
      pipelineTemplate: "ops",
      skillsMust: ["excel"],
      description: "Run events.",
    });
    expect(j.status).toBe(200);
    jobId = j.body.data.id;
    expect(j.body.data.stages.map((s: any) => s.name)).toEqual([
      "Applied",
      "Screen",
      "Interview",
      "Offer",
      "Hired",
    ]);
    expect(
      (await v1(keys.recruiter, "POST", `/jobs/${jobId}/actions`, { action: "publish" })).status,
    ).toBe(409);
    await v1(keys.recruiter, "POST", `/jobs/${jobId}/approve-description`, {});
    const p = await v1(keys.recruiter, "POST", `/jobs/${jobId}/actions`, { action: "publish" });
    expect(p.body.data.status).toBe("open");
  });
  it("candidate -> application -> move -> board", async () => {
    const c = await v1(keys.recruiter, "POST", "/candidates", {
      fullName: "Rhea Rao",
      email: "rhea.rao@example.test",
      phone: "9000000001",
      skills: ["excel"],
    });
    expect(c.status).toBe(201);
    candId = c.body.data.candidate.id;
    const dup = await v1(keys.recruiter, "POST", "/candidates", {
      fullName: "Rhea R",
      email: "RHEA.rao@example.test",
    });
    expect(dup.status).toBe(409);
    expect(dup.body.error.details.duplicates[0].candidate_id).toBe(candId);
    const a = await v1(keys.recruiter, "POST", "/applications", {
      candidate_id: candId,
      job_id: jobId,
    });
    expect(a.status).toBe(201);
    appId = a.body.data.id;
    const job = (await v1(keys.recruiter, "GET", `/jobs/${jobId}`)).body.data;
    const m = await v1(keys.recruiter, "POST", `/applications/${appId}/move`, {
      stage_id: job.stages[1].id,
    });
    expect(m.body.data.to).toBe("Screen");
    const board = await v1(keys.recruiter, "GET", `/jobs/${jobId}/pipeline`);
    expect(board.body.data.cards).toHaveLength(1);
    expect(board.body.data.stages[1].count).toBe(1);
    const list = await v1(keys.recruiter, "GET", `/applications?job_id=${jobId}&limit=5`);
    expect(list.body.data[0].full_name).toBe("Rhea Rao");
    expect(list.body.next_cursor).toBeNull();
    const tl = await v1(keys.recruiter, "GET", `/candidates/${candId}/timeline`);
    expect(tl.body.data.map((e: any) => e.type)).toContain("stage_changed");
    const search = await v1(keys.recruiter, "GET", "/candidates?q=rhea&limit=5");
    expect(search.body.data).toHaveLength(1);
    expect(JSON.stringify(search.body)).not.toContain("rhea.rao@example.test");
  });
  it("permissions: read-only key cannot write, viewer role cannot write, interviewer sees nothing unassigned", async () => {
    expect((await v1(keys.viewerRead, "POST", "/pools", { name: "x pool" })).status).toBe(403);
    const w = await v1(keys.viewer, "POST", "/pools", { name: "viewer pool" });
    expect(w.status).toBe(403);
    expect(w.body.error.code).toBe("forbidden");
    expect((await v1(keys.interviewer, "GET", `/candidates/${candId}`)).status).toBe(404);
    expect((await v1(keys.interviewer, "GET", "/jobs")).body.data).toEqual([]);
    expect((await v1(keys.agency, "GET", "/candidates")).body.data).toEqual([]);
    expect((await v1(keys.recruiter, "GET", "/requisitions/not-a-uuid")).status).toBe(404);
    expect((await v1(keys.recruiter, "POST", "/jobs", { title: "x" })).status).toBe(400);
  });
  it("pools, tags, notes, tasks, views work through the API", async () => {
    const pool = await v1(keys.recruiter, "POST", "/pools", { name: "Ops stars" });
    expect(pool.status).toBe(201);
    await v1(keys.recruiter, "POST", `/pools/${pool.body.data.id}/members`, {
      candidate_id: candId,
    });
    expect(
      (await v1(keys.recruiter, "GET", `/pools/${pool.body.data.id}`)).body.data.members,
    ).toHaveLength(1);
    await v1(keys.recruiter, "POST", `/candidates/${candId}/tags`, { name: "Strong" });
    await v1(keys.recruiter, "POST", `/candidates/${candId}/notes`, { body: "Great call" });
    expect((await v1(keys.recruiter, "GET", `/candidates/${candId}/notes`)).body.data[0].body).toBe(
      "Great call",
    );
    const task = await v1(keys.recruiter, "POST", "/tasks", {
      title: "Send offer details",
      candidate_id: candId,
    });
    expect(
      (await v1(keys.recruiter, "POST", `/tasks/${task.body.data.id}/complete`, {})).body.data
        .status,
    ).toBe("done");
    expect(
      (await v1(keys.recruiter, "GET", "/home-counts")).body.data.jobsOpen,
    ).toBeGreaterThanOrEqual(1);
    expect(
      (await v1(keys.recruiter, "GET", "/rejection-reasons?kind=reject")).body.data.length,
    ).toBeGreaterThan(5);
  });
  it("idempotency key makes a repeated POST safe", async () => {
    const send = () =>
      handleApiV1(
        new Request("http://localhost:4100/api/v1/pools", {
          method: "POST",
          headers: {
            authorization: `Bearer ${keys.recruiter}`,
            "idempotency-key": "pool-1",
            "content-type": "application/json",
          },
          body: JSON.stringify({ name: "Idem pool" }),
        }),
      );
    const a = await send();
    const b = await send();
    expect(a.status).toBe(201);
    expect(b.headers.get("idempotent-replayed")).toBe("true");
  });
  it("OpenAPI lists the new resources", () => {
    const paths = Object.keys((buildOpenApi() as any).paths);
    for (const p of [
      "/jobs",
      "/jobs/{id}/pipeline",
      "/candidates",
      "/applications/{id}/move",
      "/requisitions",
      "/pools",
    ])
      expect(paths, p).toContain(p);
  });
});

describe("web app API /api/app (session cookie)", () => {
  it("needs a session, checks the origin, and runs the same rules", async () => {
    const noCookie = await handleAppApi(new Request("http://localhost:4100/api/app/jobs"));
    expect(noCookie.status).toBe(401);
    const cookie = await cookieFor("asha.admin@example.test", "magnet_admin");
    const ok = await handleAppApi(
      new Request("http://localhost:4100/api/app/jobs", { headers: { cookie } }),
    );
    expect(ok.status).toBe(200);
    const bad = await handleAppApi(
      new Request("http://localhost:4100/api/app/pools", {
        method: "POST",
        headers: { cookie, origin: "https://evil.example.com", "content-type": "application/json" },
        body: JSON.stringify({ name: "csrf" }),
      }),
    );
    expect(bad.status).toBe(403);
    const vcookie = await cookieFor("vera.viewer@example.test", "viewer");
    const w = await handleAppApi(
      new Request("http://localhost:4100/api/app/pools", {
        method: "POST",
        headers: {
          cookie: vcookie,
          origin: "http://localhost:4100",
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "viewer pool" }),
      }),
    );
    expect(w.status).toBe(403);
  });
});

describe("MCP hiring tools", () => {
  const call = async (key: string, name: string, args: unknown = {}) => {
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
    return { isError: !!b.result?.isError, out: b.result?.content?.[0]?.text, body: b };
  };
  it("writes default to dry_run and change nothing; dry_run=false does it", async () => {
    const dry = await call(keys.recruiter, "jobs_create", {
      title: "MCP Job",
      pipelineTemplate: "design",
    });
    expect(JSON.parse(dry.out)).toMatchObject({ dry_run: true });
    expect((await call(keys.recruiter, "jobs_list", { q: "MCP Job" })).out as string).not.toContain(
      'MCP Job"',
    );
    const real = await call(keys.recruiter, "jobs_create", {
      title: "MCP Job",
      pipelineTemplate: "design",
      dry_run: false,
    });
    const job = JSON.parse(real.out);
    expect(job.title).toBe("MCP Job");
    const cand = JSON.parse(
      (
        await call(keys.recruiter, "candidates_create", {
          fullName: "Mcp Person",
          email: "mcp.person@example.test",
          jobId: job.id,
          dry_run: false,
        })
      ).out,
    );
    const app = cand.application;
    const stages = job.stages;
    const mv = JSON.parse(
      (await call(keys.recruiter, "applications_move", { id: app.id, stage_id: stages[1].id })).out,
    );
    expect(mv).toMatchObject({ dry_run: true, ok: true });
    expect(
      JSON.parse(
        (
          await call(keys.recruiter, "applications_move", {
            id: app.id,
            stage_id: stages[1].id,
            dry_run: false,
          })
        ).out,
      ).ok,
    ).toBe(true);
    const reasons = JSON.parse(
      (await call(keys.recruiter, "rejection_reasons", { kind: "reject" })).out,
    );
    const rej = JSON.parse(
      (await call(keys.recruiter, "applications_reject", { id: app.id, reason_id: reasons[0].id }))
        .out,
    );
    expect(rej.dry_run).toBe(true);
    // no approved rubric yet: the score is refused, with a plain message
    const refused = await call(keys.recruiter, "applications_score", {
      id: app.id,
      dry_run: false,
    });
    expect(refused.isError).toBe(true);
    expect(refused.out).toMatch(/no approved scoring rubric/);
    await approvedRubric(P.recruiter, job.id);
    const panel = JSON.parse(
      (await call(keys.recruiter, "applications_score", { id: app.id, dry_run: false })).out,
    );
    expect(panel.match.model).toBe("mock");
  });
  it("tools enforce the person's role inside", async () => {
    const r = await call(keys.viewer, "pools_create", { name: "mcp viewer pool", dry_run: false });
    expect(r.isError).toBe(true);
    expect((await call(keys.interviewer, "candidates_search", {})).out).toMatch(/"data": \[\]/);
  });
  it("every hiring tool is documented and write tools take dry_run", () => {
    const docs = readFileSync("docs/mcp-tools/ats.md", "utf8");
    const mine = listStaticTools().filter((x) =>
      ["requisitions", "jobs", "candidates", "applications", "pools", "tasks"].includes(x.group),
    );
    expect(mine.length).toBeGreaterThan(30);
    for (const tool of mine) expect(docs, tool.name).toContain(`\`${tool.name}\``);
    for (const tool of mine.filter((x) => x.scope === "magnet:write"))
      expect(Object.keys(tool.input!.shape), tool.name).toContain("dry_run");
  });
});

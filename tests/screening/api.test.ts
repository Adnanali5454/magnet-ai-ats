/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { cookieFor } from "../helpers/as-user";
import { makeActors, openJob } from "../ats/_kit";
import {
  addApplicant,
  drainScoring,
  queue,
  STRONG,
  useCollectingQueue,
  WEAK,
} from "../helpers/screening-kit";
import { handleApiV1, handleAppApi } from "../../src/server/rest/router";
import { handleMcpRequest } from "../../src/server/mcp/http";
import { createApiKey } from "../../src/server/rest/keys";
import { resetRateLimits } from "../../src/server/rest/limits";
import { createSubscription } from "../../src/server/webhooks/outbound";
import { webhookDeliveriesOut, auditLog } from "../../src/server/db/schema";
import { buildOpenApi } from "../../src/server/rest/openapi";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("screening");
let P: Record<string, Actor>;
const keys: Record<string, string> = {};
let jobId = "";
let rpc = 0;
const apps: string[] = [];

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  for (const k of ["admin", "recruiter", "viewer", "interviewer", "agency"] as const)
    keys[k] = (
      await createApiKey(
        t.db,
        t.workspaceId,
        { userId: P[k].userId!, label: k },
        { name: k, scopes: ["read", "write"], rateLimitPerMin: 100000 },
      )
    ).plaintext;
  jobId = (await openJob(P.recruiter, { title: "API Role" })).id;
  for (let i = 0; i < 4; i++)
    apps.push(
      (
        await addApplicant(P.recruiter, jobId, {
          name: `Api Person ${i}`,
          text: i < 2 ? STRONG : WEAK,
          experienceMonths: 36,
          notice: 30,
        })
      ).applicationId,
    );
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
        id: ++rpc,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
  );
  const text = await res.text();
  const b = JSON.parse(
    text.includes("data:")
      ? text
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5))
          .pop()!
      : text,
  );
  return {
    isError: !!b.result?.isError,
    data: b.result?.content?.[0]?.text ? safe(b.result.content[0].text) : null,
  };
};
const safe = (s: string) => {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};

const CRITERIA = {
  criteria: [
    { label: "TypeScript and Node", weight: 8, keywords: ["typescript", "node"] },
    { label: "SQL databases", weight: 5, keywords: ["sql"] },
  ],
};

/** Approving is a person in the web app: the same route through the session. */
async function webApprove(jobId: string, version: number) {
  const cookie = await cookieFor("rohan.recruiter@example.test", "recruiter");
  return handleAppApi(
    new Request(`http://localhost:4100/api/app/jobs/${jobId}/rubric/${version}/approve`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json", origin: "http://localhost:4100" },
      body: "{}",
    }),
  );
}

describe("REST screening", () => {
  it("rubric: save a draft, approve, read; the OpenAPI document lists the routes", async () => {
    const saved = await v1(keys.recruiter, "PUT", `/jobs/${jobId}/rubric`, CRITERIA);
    expect(saved.status).toBe(201);
    const dry = await v1(keys.recruiter, "PUT", `/jobs/${jobId}/rubric`, {
      ...CRITERIA,
      dry_run: true,
    });
    expect(dry.body.data.dry_run).toBe(true);
    const viaKey = await v1(
      keys.recruiter,
      "POST",
      `/jobs/${jobId}/rubric/${saved.body.data.version}/approve`,
      {},
    );
    expect(viaKey.status).toBe(403); // even a human written version needs a person in the web app
    const ap = await webApprove(jobId, saved.body.data.version);
    expect(ap.status).toBe(200);
    const got = await v1(keys.recruiter, "GET", `/jobs/${jobId}/rubric`);
    expect(got.body.data.active.version).toBe(saved.body.data.version);
    const spec: any = buildOpenApi();
    for (const p of [
      "/jobs/{id}/rubric",
      "/jobs/{id}/shortlist",
      "/jobs/{id}/scoring/estimate",
      "/applications/{id}/explain",
      "/screening/fairness",
    ])
      expect(Object.keys(spec.paths)).toContain(p);
  });

  it("an AI drafted rubric cannot be approved with an API key, only from the web session", async () => {
    const d = await v1(keys.recruiter, "POST", `/jobs/${jobId}/rubric/draft`, {
      text: "Need 3 years of TypeScript and SQL. Notice period under 30 days.",
    });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    const v = d.body.data.draft.version;
    const viaKey = await v1(keys.recruiter, "POST", `/jobs/${jobId}/rubric/${v}/approve`, {});
    expect(viaKey.status).toBe(403);
    expect(viaKey.body.error.message).toMatch(/web app/);
    const cookie = await cookieFor("rohan.recruiter@example.test", "recruiter");
    const viaWeb = await handleAppApi(
      new Request(`http://localhost:4100/api/app/jobs/${jobId}/rubric/${v}/approve`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json", origin: "http://localhost:4100" },
        body: "{}",
      }),
    );
    expect(viaWeb.status).toBe(200);
    // put the plain rubric back as active for the next tests
    const again = await v1(keys.recruiter, "PUT", `/jobs/${jobId}/rubric`, CRITERIA);
    expect((await webApprove(jobId, again.body.data.version)).status).toBe(200);
  });

  it("estimate, confirm, run with progress, shortlist, explain, compare, application.scored webhook", async () => {
    await createSubscription(t.db, t.workspaceId, { userId: P.admin.userId, label: "t" } as never, {
      url: "https://hooks.example.com/x",
      events: ["application.scored", "screening.run_completed"],
    });
    const est = await v1(keys.recruiter, "POST", `/jobs/${jobId}/scoring/estimate`, {
      scope: "new",
    });
    expect(est.body.data.applications).toBe(4);
    expect(est.body.data.ids).toBeUndefined();
    const noConfirm = await v1(keys.recruiter, "POST", `/jobs/${jobId}/scoring/runs`, {
      scope: "new",
    });
    expect(noConfirm.status).toBe(400);
    expect(queue).toHaveLength(0);
    const run = await v1(keys.recruiter, "POST", `/jobs/${jobId}/scoring/runs`, {
      scope: "new",
      confirm: true,
      confirm_estimate_usd: est.body.data.estimate_usd,
    });
    expect(run.status).toBe(201);
    await drainScoring(t.db, 4);
    const st = await v1(keys.recruiter, "GET", `/scoring/runs/${run.body.data.id}`);
    expect(st.body.data.status).toBe("done");
    const sl = await v1(keys.viewer, "GET", `/jobs/${jobId}/shortlist?top_n=2`);
    expect(sl.status).toBe(200);
    expect(sl.body.data.rows).toHaveLength(4);
    expect(sl.body.data.rows[0].reasons.length).toBeGreaterThan(0);
    const ex = await v1(keys.recruiter, "GET", `/applications/${apps[0]}/explain`);
    expect(ex.body.data.lines.length).toBeGreaterThan(2);
    const cmp = await v1(keys.recruiter, "POST", `/jobs/${jobId}/compare`, {
      application_ids: [apps[0], apps[3]],
    });
    expect(cmp.body.data.people).toHaveLength(2);
    const hooks = await t.db.select().from(webhookDeliveriesOut);
    expect(hooks.length).toBeGreaterThan(0);
    const panel = await v1(keys.recruiter, "POST", `/applications/${apps[1]}/ai/score`, {});
    expect(panel.status).toBe(200);
  });

  it("roles: viewer reads but cannot start runs or change the rubric; interviewer and agency get 403 everywhere", async () => {
    expect(
      (
        await v1(keys.viewer, "POST", `/jobs/${jobId}/scoring/runs`, {
          scope: "all",
          confirm: true,
        })
      ).status,
    ).toBe(403);
    expect((await v1(keys.viewer, "PUT", `/jobs/${jobId}/rubric`, CRITERIA)).status).toBe(403);
    for (const who of ["interviewer", "agency"]) {
      for (const [m, p, b] of [
        ["GET", `/jobs/${jobId}/rubric`, undefined],
        ["GET", `/jobs/${jobId}/shortlist`, undefined],
        ["GET", `/applications/${apps[0]}/explain`, undefined],
        ["POST", `/jobs/${jobId}/scoring/estimate`, { scope: "all" }],
        ["GET", `/screening/fairness`, undefined],
        ["GET", `/applications/${apps[0]}/anonymised-resume`, undefined],
      ] as const) {
        const r = await v1(keys[who], m, p, b);
        expect(r.status, `${who} ${m} ${p}`).toBeGreaterThanOrEqual(403);
        expect(r.status).toBeLessThan(500);
      }
    }
    // an interviewer assigned to a candidate still sees no AI panel
    expect(
      (await v1(keys.interviewer, "GET", `/applications/${apps[0]}/ai`)).status,
    ).toBeGreaterThanOrEqual(403);
  });

  it("blind mode and un-blind over REST write the audit entry", async () => {
    await v1(keys.recruiter, "PUT", `/jobs/${jobId}/screening-settings`, { blind_mode: true });
    const sl = await v1(keys.recruiter, "GET", `/jobs/${jobId}/shortlist`);
    expect(sl.body.data.blind_mode).toBe(true);
    expect(
      sl.body.data.rows.every((r: any) => r.blinded && /^Candidate [A-Z0-9]{4}$/.test(r.name)),
    ).toBe(true);
    const un = await v1(keys.recruiter, "POST", `/applications/${apps[0]}/unblind`, {
      reason: "Calling after shortlist",
    });
    expect(un.status).toBe(200);
    expect(
      (await t.db.select().from(auditLog).where(eq(auditLog.action, "application.unblinded")))
        .length,
    ).toBeGreaterThan(0);
    await v1(keys.recruiter, "PUT", `/jobs/${jobId}/screening-settings`, { blind_mode: false });
  });
});

describe("MCP screening tools", () => {
  it("screening_run defaults to a dry run that returns the estimate and queues nothing", async () => {
    queue.length = 0;
    const job2 = (await openJob(P.recruiter, { title: "MCP Role" })).id;
    await addApplicant(P.recruiter, job2, { name: "Mcp One", text: STRONG });
    const sc = await mcp(keys.recruiter, "screening_set_criteria", { job_id: job2, ...CRITERIA });
    expect(sc.data.dry_run).toBe(true);
    const real = await mcp(keys.recruiter, "screening_set_criteria", {
      job_id: job2,
      ...CRITERIA,
      dry_run: false,
    });
    expect(real.data.status).toBe("draft");
    const refused = await mcp(keys.recruiter, "screening_approve_rubric", {
      job_id: job2,
      version: real.data.version,
      dry_run: false,
    });
    expect(JSON.stringify(refused)).toMatch(/web app/);
    expect((await webApprove(job2, real.data.version)).status).toBe(200);
    const dry = await mcp(keys.recruiter, "screening_run", { job_id: job2 });
    expect(dry.data.dry_run).toBe(true);
    expect(dry.data.estimate.applications).toBe(1);
    expect(queue).toHaveLength(0);
    const go = await mcp(keys.recruiter, "screening_run", {
      job_id: job2,
      dry_run: false,
      confirm_estimate_usd: dry.data.estimate.estimate_usd,
    });
    expect(go.data.status).toBe("running");
    await drainScoring(t.db, 2);
    const status = await mcp(keys.recruiter, "screening_run_status", { run_id: go.data.id });
    expect(status.data.status).toBe("done");
    const sl = await mcp(keys.recruiter, "screening_get_shortlist", { job_id: job2 });
    expect(sl.data.rows).toHaveLength(1);
    const ex = await mcp(keys.recruiter, "screening_explain", {
      application_id: sl.data.rows[0].id,
    });
    expect(ex.data.rank).toBe(1);
    const fair = await mcp(keys.recruiter, "screening_fairness", { job_id: job2 });
    expect(fair.data.applications).toBe(1);
  });
  it("tools refuse interviewers and agency", async () => {
    for (const who of ["interviewer", "agency"]) {
      expect((await mcp(keys[who], "screening_get_rubric", { job_id: jobId })).isError).toBe(true);
      expect((await mcp(keys[who], "screening_get_shortlist", { job_id: jobId })).isError).toBe(
        true,
      );
    }
  });
});

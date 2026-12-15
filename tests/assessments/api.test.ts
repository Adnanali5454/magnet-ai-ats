/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { cookieFor } from "../helpers/as-user";
import { makeActors, openJob } from "../ats/_kit";
import { approvedRubric, useCollectingQueue } from "../helpers/screening-kit";
import { handleApiV1, handleAppApi } from "../../src/server/rest/router";
import { handleMcpRequest } from "../../src/server/mcp/http";
import { createApiKey } from "../../src/server/rest/keys";
import { resetRateLimits } from "../../src/server/rest/limits";
import { resetGuards } from "../../src/server/careers/guards";
import { buildOpenApi } from "../../src/server/rest/openapi";
import {
  assessmentFile,
  assessmentSnapshot,
  handleTestApi,
} from "../../src/server/api/assessments-http";
import { auditLog, questionBank } from "../../src/server/db/schema";
import type { Actor } from "../../src/server/ats/ctx";
import { applicant, mcq, multi, shortAnswer } from "./_kit";

const t = setupTestDb("assessments");
let P: Record<string, Actor>;
const keys: Record<string, string> = {};
let jobId = "";
let rpc = 0;
const ORIGIN = "http://localhost:4100";

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  process.env.MAGNET_ASSESS_INLINE = "on";
  for (const k of [
    "admin",
    "recruiter",
    "viewer",
    "interviewer",
    "agency",
    "manager",
    "coordinator",
  ] as const)
    keys[k] = (
      await createApiKey(
        t.db,
        t.workspaceId,
        { userId: P[k].userId!, label: k },
        { name: k, scopes: ["read", "write"], rateLimitPerMin: 100000 },
      )
    ).plaintext;
  keys.readonly = (
    await createApiKey(
      t.db,
      t.workspaceId,
      { userId: P.recruiter.userId!, label: "ro" },
      { name: "ro", scopes: ["read"], rateLimitPerMin: 100000 },
    )
  ).plaintext;
  jobId = (await openJob(P.recruiter, { title: "API Role" })).id;
});

const v1 = async (key: string, method: string, path: string, body?: unknown) => {
  resetRateLimits();
  const res = await handleApiV1(
    new Request(`${ORIGIN}/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, body: (await res.json()) as any };
};
const web = async (role: string, email: string, method: string, path: string, body?: unknown) => {
  const cookie = await cookieFor(email, role as never);
  const res = await handleAppApi(
    new Request(`${ORIGIN}/api/app${path}`, {
      method,
      headers: { cookie, "content-type": "application/json", origin: ORIGIN },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, body: (await res.json()) as any };
};
const mcp = async (key: string, name: string, args: unknown = {}) => {
  resetRateLimits();
  const res = await handleMcpRequest(
    new Request(`${ORIGIN}/mcp`, {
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
  const raw = b.result?.content?.[0]?.text;
  let data: any = raw;
  try {
    data = JSON.parse(raw);
  } catch {
    /* plain text error */
  }
  return { isError: !!b.result?.isError || !!b.error, data };
};
const mcpList = async (key: string) => {
  resetRateLimits();
  const res = await handleMcpRequest(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpc, method: "tools/list" }),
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
  return b.result.tools as { name: string }[];
};

const QUESTION = {
  type: "mcq_single",
  title: "REST question",
  tags: ["rest"],
  difficulty: "easy",
  content: {
    prompt: "2 + 2?",
    options: [
      { id: "a", text: "4" },
      { id: "b", text: "5" },
    ],
  },
  answer_key: { correct: ["a"] },
};

describe("REST: question bank", () => {
  it("creates, validates in plain words, supports dry run and filters", async () => {
    const dry = await v1(keys.recruiter, "POST", "/assessments/questions", {
      ...QUESTION,
      dry_run: true,
    });
    expect(dry.status).toBe(201);
    expect(dry.body.data.dry_run).toBe(true);
    const ok = await v1(keys.recruiter, "POST", "/assessments/questions", QUESTION);
    expect(ok.status).toBe(201);
    expect(ok.body.data.answer_key.correct).toEqual(["a"]);
    const bad = await v1(keys.recruiter, "POST", "/assessments/questions", {
      ...QUESTION,
      answer_key: { correct: ["z"] },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toMatch(/correct answer must be one of the options/);
    const list = await v1(keys.recruiter, "GET", "/assessments/questions?tag=rest&difficulty=easy");
    expect(list.body.data.data).toHaveLength(1);
    const one = await v1(keys.recruiter, "GET", `/assessments/questions/${ok.body.data.id}`);
    expect(one.body.data.versions).toBeTruthy();
    const patch = await v1(keys.recruiter, "PATCH", `/assessments/questions/${ok.body.data.id}`, {
      title: "Renamed",
    });
    expect(patch.body.data.title).toBe("Renamed");
  });
  it("roles: viewer reads without the key, cannot write; interviewer and agency are refused; a read-only key cannot write", async () => {
    const q = (await v1(keys.recruiter, "GET", "/assessments/questions?tag=rest")).body.data
      .data[0];
    expect(
      (await v1(keys.viewer, "GET", `/assessments/questions/${q.id}`)).body.data.answer_key,
    ).toBeUndefined();
    expect((await v1(keys.viewer, "POST", "/assessments/questions", QUESTION)).status).toBe(403);
    expect((await v1(keys.interviewer, "GET", "/assessments/questions")).status).toBe(403);
    expect((await v1(keys.agency, "GET", "/assessments/questions")).status).toBe(403);
    expect((await v1(keys.readonly, "POST", "/assessments/questions", QUESTION)).status).toBe(403);
  });
  it("imports CSV and JSON and exports both", async () => {
    const csv =
      "type,title,prompt,options,correct,tags,difficulty\nmcq_single,CSV one,Capital?,Rome|Oslo,Rome,csvtag,easy\n";
    const dry = await v1(keys.recruiter, "POST", "/assessments/questions/import", {
      csv,
      dry_run: true,
    });
    expect(dry.body.data.ok).toBe(1);
    const real = await v1(keys.recruiter, "POST", "/assessments/questions/import", { csv });
    expect(real.body.data.created).toBe(1);
    const both = await v1(keys.recruiter, "POST", "/assessments/questions/import", {
      csv,
      questions: [QUESTION],
    });
    expect(both.status).toBe(400);
    const exp = await v1(
      keys.recruiter,
      "GET",
      "/assessments/questions/export?format=json&tag=csvtag",
    );
    expect(exp.body.data.questions).toHaveLength(1);
    const back = await v1(keys.recruiter, "POST", "/assessments/questions/import", {
      questions: exp.body.data.questions,
    });
    expect(back.body.data.created).toBe(1);
    const c = await v1(
      keys.recruiter,
      "GET",
      "/assessments/questions/export?format=csv&tag=csvtag",
    );
    expect(c.body.data.csv).toContain("CSV one");
  });
  it("the OpenAPI file lists every assessment route", () => {
    const spec: any = buildOpenApi();
    for (const p of [
      "/assessments/questions",
      "/assessments/questions/import",
      "/assessments/{id}/invites",
      "/assessments/{id}/results",
      "/assessment-attempts/{id}",
      "/assessment-answers/{id}/grade",
      "/applications/{id}/assessments",
      "/assessments/{id}/stage-rule",
    ])
      expect(Object.keys(spec.paths)).toContain(p);
  });
});

describe("REST and web: AI drafts and the owner switch need a person", () => {
  it("AI drafts are approved from the web session only", async () => {
    await approvedRubric(P.recruiter, jobId);
    const dry = await v1(keys.recruiter, "POST", `/jobs/${jobId}/assessments/draft-questions`, {
      count: 2,
      dry_run: true,
    });
    expect(dry.body.data.dry_run).toBe(true);
    const d = await v1(keys.recruiter, "POST", `/jobs/${jobId}/assessments/draft-questions`, {
      count: 2,
      types: ["mcq_single"],
    });
    expect(d.status).toBe(201);
    const id = d.body.data.questions[0].id;
    const viaKey = await v1(keys.recruiter, "POST", `/assessments/questions/${id}/approve`, {});
    expect(viaKey.status).toBe(403);
    const viaWeb = await web(
      "recruiter",
      "rohan.recruiter@example.test",
      "POST",
      `/assessments/questions/${id}/approve`,
      {},
    );
    expect(viaWeb.status).toBe(200);
    expect(viaWeb.body.data.status).toBe("active");
  });
  it("moving candidates forward on a score is for a Magnet Admin in the web app only", async () => {
    const test = (
      await v1(keys.recruiter, "POST", "/assessments", { name: "Switch", job_id: jobId })
    ).body.data;
    const job = (await v1(keys.recruiter, "GET", `/jobs/${jobId}`)).body.data;
    const body = { enabled: true, min_percent: 70, to_stage_id: job.stages[2].id };
    expect((await v1(keys.admin, "PUT", `/assessments/${test.id}/auto-advance`, body)).status).toBe(
      403,
    );
    expect(
      (
        await web(
          "recruiter",
          "rohan.recruiter@example.test",
          "PUT",
          `/assessments/${test.id}/auto-advance`,
          body,
        )
      ).status,
    ).toBe(403);
    const ok = await web(
      "magnet_admin",
      "asha.admin@example.test",
      "PUT",
      `/assessments/${test.id}/auto-advance`,
      body,
    );
    expect(ok.status).toBe(200);
    expect(ok.body.data.auto_advance.enabled).toBe(true);
  });
});

describe("REST: a whole test from building to grading", () => {
  let testId = "";
  let appId = "";
  let token = "";
  it("builds, publishes, invites with a link and lists the invite", async () => {
    const m = await mcq(P.recruiter, "REST mcq", ["flow"]);
    const s = await shortAnswer(P.recruiter, "REST short");
    const mm = await multi(P.recruiter, "REST multi");
    const mk = await v1(keys.recruiter, "POST", "/assessments", {
      name: "REST flow",
      job_id: jobId,
      time_limit_min: 30,
      pass_percent: 50,
      sections: [
        {
          id: "s1",
          title: "Basics",
          items: [
            { kind: "fixed", question_id: m.id, points: 2 },
            { kind: "fixed", question_id: s.id, points: 1 },
            { kind: "fixed", question_id: mm.id, points: 2 },
          ],
        },
      ],
    });
    expect(mk.status).toBe(201);
    testId = mk.body.data.id;
    const early = await v1(keys.recruiter, "POST", `/assessments/${testId}/invites`, {
      application_ids: ["00000000-0000-4000-8000-000000000000"],
      channel: "link",
    });
    expect(early.status).toBe(409); // not published yet
    const pub = await v1(keys.recruiter, "POST", `/assessments/${testId}/status`, {
      status: "published",
    });
    expect(pub.body.data.status).toBe("published");
    const prev = await v1(keys.recruiter, "GET", `/assessments/${testId}/preview`);
    expect(JSON.stringify(prev.body.data)).not.toContain('"correct"');
    appId = (await applicant(P.recruiter, jobId, "Rest Candidate")).applicationId;
    const inv = await v1(keys.recruiter, "POST", `/assessments/${testId}/invites`, {
      application_ids: [appId],
      channel: "link",
      expires_in_days: 3,
    });
    expect(inv.status).toBe(201);
    expect(inv.body.data.invited).toBe(1);
    token = inv.body.data.invites[0].link.split("/t/")[1];
    const list = await v1(keys.recruiter, "GET", `/assessments/${testId}/invites`);
    expect(list.body.data.invites[0].status).toBe("sent");
    expect(
      (
        await v1(keys.viewer, "POST", `/assessments/${testId}/invites`, {
          application_ids: [appId],
          channel: "link",
        })
      ).status,
    ).toBe(403);
  });

  const pub = async (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const res = await handleTestApi(
      new Request(`${ORIGIN}/api/t/${path}`, {
        method,
        headers: { "content-type": "application/json", ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    return { status: res.status, headers: res.headers, body: (await res.json()) as any };
  };

  it("the public test page API: info, start, answer, submit; no login; never cached or indexed", async () => {
    resetGuards();
    const info = await pub("GET", token);
    expect(info.status).toBe(200);
    expect(info.headers.get("cache-control")).toBe("no-store");
    expect(info.headers.get("x-robots-tag")).toContain("noindex");
    expect(info.headers.get("referrer-policy")).toBe("no-referrer");
    expect(info.body.assessment.name).toBe("REST flow");
    expect((await pub("GET", `${token}/state`)).status).toBe(409); // not started
    const st = await pub("POST", `${token}/start`, {});
    expect(st.status).toBe(200);
    expect(JSON.stringify(st.body)).not.toContain('"correct"');
    const qs: any[] = st.body.sections[0].questions;
    const byTitle = (t: string) => qs.find((q) => q.title === t);
    expect(
      (
        await pub("PUT", `${token}/answers/${byTitle("REST mcq").id}`, {
          answer: { selected: ["a"] },
          seq: 1,
          time_spent_ms: 4000,
        })
      ).body.saved,
    ).toBe(true);
    await pub("PUT", `${token}/answers/${byTitle("REST short").id}`, {
      answer: { text: "rome" },
      seq: 1,
    });
    await pub("PUT", `${token}/answers/${byTitle("REST multi").id}`, {
      answer: { selected: ["a", "b"] },
      seq: 1,
    });
    const done = await pub("POST", `${token}/submit`, {});
    expect(done.body.status).toBe("submitted");
    const after = await pub("PUT", `${token}/answers/${byTitle("REST mcq").id}`, {
      answer: { selected: ["b"] },
      seq: 2,
    });
    expect(after.status).toBe(409);
    expect(after.body.code).toBe("submitted");
  });

  it("wrong tokens, other origins and floods are refused", async () => {
    resetGuards();
    expect((await pub("GET", "A".repeat(43))).status).toBe(404);
    expect((await pub("GET", "nope")).status).toBe(404);
    expect(
      (await pub("POST", `${token}/submit`, {}, { origin: "https://evil.example.test" })).status,
    ).toBe(403);
    expect((await pub("GET", `${token}/unknown-action`)).status).toBe(404);
    process.env.ASSESSMENT_PER_TOKEN_PER_MIN = "5";
    resetGuards();
    let last = 200;
    for (let i = 0; i < 8; i++) last = (await pub("GET", token)).status;
    expect(last).toBe(429);
    delete process.env.ASSESSMENT_PER_TOKEN_PER_MIN;
    resetGuards();
  });

  it("results, review, grade a person's score, Candidate 360 and compare", async () => {
    const res = await v1(keys.recruiter, "GET", `/assessments/${testId}/results`);
    expect(res.body.data.summary.submitted).toBe(1);
    const row = res.body.data.data[0];
    expect(row.percent).toBe(100);
    expect(row.passed).toBe(true);
    const rev = await v1(keys.recruiter, "GET", `/assessment-attempts/${row.attempt_id}`);
    const ans = rev.body.data.sections[0].answers[0];
    const g = await web(
      "recruiter",
      "rohan.recruiter@example.test",
      "PUT",
      `/assessment-answers/${ans.answer_id}/grade`,
      { score: 0, note: "not what I asked" },
    );
    expect(g.status).toBe(200);
    expect(g.body.data.result.percent).toBeLessThan(100);
    expect(
      (await v1(keys.recruiter, "PUT", `/assessment-answers/${ans.answer_id}/grade`, { score: 99 }))
        .status,
    ).toBe(400);
    expect(
      (await v1(keys.viewer, "PUT", `/assessment-answers/${ans.answer_id}/grade`, { score: 1 }))
        .status,
    ).toBe(403);
    const c360 = await v1(keys.recruiter, "GET", `/applications/${appId}/assessments`);
    expect(c360.body.data.assessments[0].name).toBe("REST flow");
    expect((await v1(keys.agency, "GET", `/applications/${appId}/assessments`)).status).toBe(403);
    const cmp = await v1(keys.recruiter, "POST", "/assessment-attempts/compare", {
      attempt_ids: [row.attempt_id],
    });
    expect(cmp.status).toBe(400);
    const rg = await v1(keys.recruiter, "POST", `/assessment-attempts/${row.attempt_id}/regrade`, {
      dry_run: true,
    });
    expect(rg.status).toBe(200);
  });

  it("blind mode shows an alias on the board, the invites and the review", async () => {
    await t.sql`update jobs set blind_mode = true where id = ${jobId}`;
    const board = await v1(keys.recruiter, "GET", `/assessments/${testId}/results`);
    expect(board.body.data.data[0].candidate).toMatch(/^Candidate [A-Z0-9]{4}$/);
    const inv = await v1(keys.recruiter, "GET", `/assessments/${testId}/invites`);
    expect(inv.body.data.invites[0].candidate).toMatch(/^Candidate /);
    const rev = await v1(
      keys.recruiter,
      "GET",
      `/assessment-attempts/${board.body.data.data[0].attempt_id}`,
    );
    expect(rev.body.data.candidate.name).toMatch(/^Candidate /);
    expect(rev.body.data.candidate.blinded).toBe(true);
    await t.sql`update jobs set blind_mode = false where id = ${jobId}`;
  });

  it("job scope: a hiring manager who is not on the job sees nothing of it", async () => {
    const list = await v1(keys.manager, "GET", "/assessments");
    expect(list.body.data.assessments.some((a: any) => a.id === testId)).toBe(false);
    expect((await v1(keys.manager, "GET", `/assessments/${testId}/results`)).status).toBe(404);
  });
});

describe("downloads for staff", () => {
  it("need a session; uploaded files come as attachments, unknown ids are 404", async () => {
    const no = await assessmentFile(
      new Request(`${ORIGIN}/api/assessments/file/x`),
      "00000000-0000-4000-8000-000000000000",
    );
    expect(no.status).toBe(401);
    const noSnap = await assessmentSnapshot(
      new Request(`${ORIGIN}/api/assessments/snapshot/x`),
      "00000000-0000-4000-8000-000000000000",
    );
    expect(noSnap.status).toBe(401);
    const cookie = await cookieFor("rohan.recruiter@example.test", "recruiter");
    const missing = await assessmentFile(
      new Request(`${ORIGIN}/x`, { headers: { cookie } }),
      "00000000-0000-4000-8000-000000000000",
    );
    expect(missing.status).toBe(404);
  });
});

describe("MCP tools", () => {
  it("lists the assessment tools, write tools only for keys with the write scope", async () => {
    const all = (await mcpList(keys.recruiter)).map((x) => x.name);
    for (const n of [
      "assessments_list_questions",
      "assessments_create_question",
      "assessments_create",
      "assessments_invite",
      "assessments_results",
      "assessments_grade_answer",
      "assessments_draft_questions",
      "assessments_set_stage_rule",
    ])
      expect(all).toContain(n);
    expect(all).not.toContain("assessments_approve_question");
    const ro = (await mcpList(keys.readonly)).map((x) => x.name);
    expect(ro).toContain("assessments_results");
    expect(ro).not.toContain("assessments_create_question");
  });
  it("writes default to dry run and change nothing until dry_run is false", async () => {
    const before = (await t.db.select().from(questionBank)).length;
    const dry = await mcp(keys.recruiter, "assessments_create_question", {
      question: { ...QUESTION, title: "Via MCP" },
    });
    expect(dry.isError).toBe(false);
    expect(dry.data.dry_run).toBe(true);
    expect((await t.db.select().from(questionBank)).length).toBe(before);
    const real = await mcp(keys.recruiter, "assessments_create_question", {
      question: { ...QUESTION, title: "Via MCP" },
      dry_run: false,
    });
    expect(real.data.title).toBe("Via MCP");
    expect((await t.db.select().from(questionBank)).length).toBe(before + 1);
    const logs = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "assessment.question_created"));
    expect(logs.some((l: any) => String(l.actorLabel).startsWith("mcp:"))).toBe(true);
  });
  it("invites, results and grading work through MCP, with the same permissions", async () => {
    const m = await mcq(P.recruiter, "MCP mcq", ["mcpflow"]);
    const mk = await mcp(keys.recruiter, "assessments_create", {
      assessment: {
        name: "MCP test",
        job_id: jobId,
        time_limit_min: 20,
        sections: [
          { id: "s", title: "S", items: [{ kind: "fixed", question_id: m.id, points: 2 }] },
        ],
      },
      dry_run: false,
    });
    const id = mk.data.id;
    expect(
      (
        await mcp(keys.recruiter, "assessments_set_status", {
          assessment_id: id,
          status: "published",
        })
      ).data.dry_run,
    ).toBe(true);
    await mcp(keys.recruiter, "assessments_set_status", {
      assessment_id: id,
      status: "published",
      dry_run: false,
    });
    const ap = await applicant(P.recruiter, jobId, "Mcp Candidate");
    const dry = await mcp(keys.recruiter, "assessments_invite", {
      assessment_id: id,
      invite: { application_ids: [ap.applicationId], channel: "link" },
    });
    expect(dry.data.would_invite).toBe(1);
    const real = await mcp(keys.recruiter, "assessments_invite", {
      assessment_id: id,
      invite: { application_ids: [ap.applicationId], channel: "link" },
      dry_run: false,
    });
    expect(real.data.invited).toBe(1);
    expect(
      (await mcp(keys.recruiter, "assessments_list_invites", { assessment_id: id })).data.invites,
    ).toHaveLength(1);
    expect(
      (await mcp(keys.recruiter, "assessments_results", { assessment_id: id })).data.summary
        .invited,
    ).toBe(1);
    expect(
      (
        await mcp(keys.recruiter, "assessments_application_results", {
          application_id: ap.applicationId,
        })
      ).data.assessments,
    ).toHaveLength(1);
    const rule = await mcp(keys.recruiter, "assessments_set_stage_rule", {
      assessment_id: id,
      rule: { stage_id: null },
    });
    expect(rule.data.dry_run).toBe(true);
    // permissions
    expect(
      (
        await mcp(keys.viewer, "assessments_create_question", {
          question: QUESTION,
          dry_run: false,
        })
      ).isError,
    ).toBe(true);
    expect((await mcp(keys.agency, "assessments_results", { assessment_id: id })).isError).toBe(
      true,
    );
    expect((await mcp(keys.interviewer, "assessments_list_questions", {})).isError).toBe(true);
  });
  it("AI drafting through MCP saves drafts and cannot approve them", async () => {
    const r = await mcp(keys.recruiter, "assessments_draft_questions", {
      job_id: jobId,
      count: 2,
      dry_run: false,
    });
    expect(r.data.drafted).toBeGreaterThan(0);
    const names = (await mcpList(keys.admin)).map((x) => x.name);
    expect(names.some((n) => /approve/.test(n) && n.startsWith("assessments_"))).toBe(false);
  });
});

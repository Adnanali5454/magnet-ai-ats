/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob } from "../ats/_kit";
import { setupIntake } from "../helpers/intake-kit";
import { handleApiV1 } from "../../src/server/rest/router";
import { handleMcpRequest } from "../../src/server/mcp/http";
import { createApiKey } from "../../src/server/rest/keys";
import { resetRateLimits } from "../../src/server/rest/limits";
import { buildOpenApi } from "../../src/server/rest/openapi";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("careers");
let P: Record<string, Actor>;
const keys: Record<string, string> = {};
let jobId = "";
let rpc = 0;

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  setupIntake();
  jobId = (await openJob(P.admin, { title: "Api Role" })).id;
  for (const k of ["admin", "recruiter", "interviewer", "agency", "viewer"] as const)
    keys[k] = (
      await createApiKey(
        t.db,
        t.workspaceId,
        { userId: P[k].userId!, label: k },
        { name: k, scopes: ["read", "write"], rateLimitPerMin: 100000 },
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
  return { isError: !!b.result?.isError, out: b.result?.content?.[0]?.text as string };
};

describe("REST /api/v1 careers", () => {
  it("is in the OpenAPI document", () => {
    const paths = Object.keys((buildOpenApi() as any).paths);
    for (const p of [
      "/careers/page",
      "/careers/page/draft",
      "/careers/page/publish",
      "/careers/settings",
      "/jobs/{id}/sources",
      "/jobs/{id}/links",
      "/jobs/{id}/careers",
      "/jobs/{id}/job-posting",
    ])
      expect(paths, p).toContain(p);
  });
  it("only Magnet Admin and Recruiter manage the careers site", async () => {
    for (const k of ["interviewer", "agency", "viewer"]) {
      expect((await v1(keys[k], "GET", "/careers/page")).status, k).toBe(403);
      expect((await v1(keys[k], "PUT", "/careers/page/draft", { data: {} })).status, k).toBe(403);
      expect((await v1(keys[k], "POST", "/careers/page/publish", {})).status, k).toBe(403);
      expect((await v1(keys[k], "GET", `/jobs/${jobId}/sources`)).status, k).toBe(403);
      expect(
        (await v1(keys[k], "POST", `/jobs/${jobId}/links`, { channel: "linkedin" })).status,
        k,
      ).toBe(403);
    }
    expect((await v1(keys.recruiter, "GET", "/careers/page")).status).toBe(200);
  });
  it("dry runs change nothing, real writes are audited", async () => {
    const body = { data: { content: [{ type: "Text", props: { heading: "Hello" } }] } };
    const dry = await v1(keys.recruiter, "PUT", "/careers/page/draft", { ...body, dry_run: true });
    expect(dry.body.data).toMatchObject({ dry_run: true, blocks: 1 });
    expect((await v1(keys.recruiter, "GET", "/careers/page")).body.data.draft).toBeNull();
    expect((await v1(keys.recruiter, "PUT", "/careers/page/draft", body)).status).toBe(200);
    expect(
      (await v1(keys.recruiter, "POST", "/careers/page/publish", { dry_run: true })).body.data
        .dry_run,
    ).toBe(true);
    expect((await v1(keys.recruiter, "GET", "/careers/page")).body.data.published).toBeNull();
    expect((await v1(keys.admin, "POST", "/careers/page/publish", {})).status).toBe(200);
    const s = await v1(keys.admin, "PUT", "/careers/settings", {
      company_name: "the company Test",
      tagline: "Hi",
      dry_run: true,
    });
    expect(s.body.data.dry_run).toBe(true);
    expect((await v1(keys.admin, "GET", "/careers/settings")).body.data.company_name).toBe(
      "the company",
    );
    expect(
      (
        await v1(keys.admin, "PUT", "/careers/settings", {
          company_name: "the company Test",
          grievance_email: "hr@example.test",
        })
      ).body.data.company_name,
    ).toBe("the company Test");
    expect(
      (await v1(keys.admin, "PUT", "/careers/settings", { accent: "javascript:1" })).status,
    ).toBe(400);
    const [a] =
      await t.sql`select count(*)::int n from audit_log where action in ('careers.page_published','careers.page_draft_saved','careers.settings_changed')`;
    expect(a.n).toBe(3);
  });
  it("makes tracked links and reports stats and the job posting", async () => {
    const dry = await v1(keys.recruiter, "POST", `/jobs/${jobId}/links`, {
      channel: "naukri",
      campaign: "c1",
      dry_run: true,
    });
    expect(dry.body.data.dry_run).toBe(true);
    expect(
      (await v1(keys.recruiter, "GET", `/jobs/${jobId}/sources`)).body.data.links,
    ).toHaveLength(0);
    const made = await v1(keys.recruiter, "POST", `/jobs/${jobId}/links`, {
      channel: "naukri",
      campaign: "c1",
    });
    expect(made.status).toBe(200);
    expect(made.body.data.url).toContain("src=naukri&cmp=c1");
    expect(
      (await v1(keys.recruiter, "GET", `/jobs/${jobId}/sources`)).body.data.links,
    ).toHaveLength(1);
    expect(
      (await v1(keys.recruiter, "POST", `/jobs/${jobId}/links`, { channel: "Bad Channel!" }))
        .status,
    ).toBe(400);
    const jp = await v1(keys.recruiter, "GET", `/jobs/${jobId}/job-posting`);
    expect(jp.body.data.problems).toEqual([]);
    expect(jp.body.data.json_ld["@type"]).toBe("JobPosting");
    const vis = await v1(keys.recruiter, "PATCH", `/jobs/${jobId}/careers`, {
      careers_visible: false,
    });
    expect(vis.body.data.careers_visible).toBe(false);
    expect((await v1(keys.recruiter, "GET", `/jobs/${jobId}/job-posting`)).body.data.public).toBe(
      false,
    );
    await v1(keys.recruiter, "PATCH", `/jobs/${jobId}/careers`, { careers_visible: true });
  });
});

describe("MCP careers tools", () => {
  it("read tools work for a recruiter and are refused for an interviewer", async () => {
    expect((await mcp(keys.recruiter, "careers_page_get")).isError).toBe(false);
    expect((await mcp(keys.recruiter, "job_source_stats", { job_id: jobId })).isError).toBe(false);
    expect((await mcp(keys.interviewer, "careers_page_get")).isError).toBe(true);
    expect((await mcp(keys.agency, "job_source_stats", { job_id: jobId })).isError).toBe(true);
  });
  it("write tools default to dry run", async () => {
    const r = await mcp(keys.recruiter, "tracked_link_create", {
      job_id: jobId,
      channel: "instagram",
    });
    expect(JSON.parse(r.out)).toMatchObject({ dry_run: true });
    expect(
      JSON.parse((await mcp(keys.recruiter, "job_source_stats", { job_id: jobId })).out).links.map(
        (l: any) => l.channel,
      ),
    ).not.toContain("instagram");
    const real = await mcp(keys.recruiter, "tracked_link_create", {
      job_id: jobId,
      channel: "instagram",
      dry_run: false,
    });
    expect(JSON.parse(real.out).dry_run).toBe(false);
    await mcp(keys.recruiter, "careers_page_save_draft", {
      data: { content: [{ type: "Text", props: { heading: "Via MCP" } }] },
      dry_run: false,
    });
    const pub = await mcp(keys.recruiter, "careers_page_publish", {});
    expect(JSON.parse(pub.out).dry_run).toBe(true);
    const chk = await mcp(keys.recruiter, "careers_job_posting_check", { job_id: jobId });
    expect(JSON.parse(chk.out).problems).toEqual([]);
  });
});

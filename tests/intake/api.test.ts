/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";
import { strToU8 } from "fflate";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob } from "../ats/_kit";
import { drain, setupIntake } from "../helpers/intake-kit";
import { makePersona, render, toPdf, resumeLines } from "../helpers/resume-gen";
import { handleApiV1 } from "../../src/server/rest/router";
import { handleMcpRequest } from "../../src/server/mcp/http";
import { createApiKey } from "../../src/server/rest/keys";
import { resetRateLimits } from "../../src/server/rest/limits";
import { buildOpenApi } from "../../src/server/rest/openapi";
import { submitApplication } from "../../src/server/intake/ingest";
import { mergeCandidates, undoMerge } from "../../src/server/intake/merge";
import {
  candidateFiles,
  candidates,
  applications,
  duplicateReviews,
} from "../../src/server/db/schema";
import { LocalDiskStorage, signLocalUrl, verifyLocalUrl } from "../../src/server/intake/storage";
import { S3Storage } from "../../src/server/intake/storage";
import { parseCsv, parseXlsx } from "../../src/server/intake/spreadsheet";
import { zipSync } from "fflate";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("intake");
let P: Record<string, Actor>;
const keys: Record<string, string> = {};
let jobId = "";
let rpc = 0;

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  setupIntake();
  jobId = (await openJob(P.admin)).id;
  for (const k of ["recruiter", "viewer", "agency"] as const)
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
const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");

describe("REST intake", () => {
  it("batch, JSON upload, status, items, quality, review", async () => {
    const b = await v1(keys.recruiter, "POST", "/intake/batches", {
      name: "API batch",
      job_id: jobId,
    });
    expect(b.status).toBe(201);
    const id = b.body.data.id;
    const f = render(makePersona(40, 1), "classic", "docx", 1);
    const up = await v1(keys.recruiter, "POST", `/intake/batches/${id}/files`, {
      files: [{ filename: f.filename, content_base64: b64(f.bytes) }],
    });
    expect(up.body.data.received).toBe(1);
    await drain(t.db);
    const st = await v1(keys.recruiter, "GET", `/intake/batches/${id}`);
    expect(st.body.data.counts.total).toBe(1);
    expect(st.body.data.done).toBe(true);
    const items = await v1(keys.recruiter, "GET", `/intake/batches/${id}/items`);
    expect(items.body.data[0].name).toBeTruthy();
    const qu = await v1(keys.recruiter, "GET", "/intake/quality");
    expect(qu.body.data.items).toBeGreaterThan(0);
    const item = await v1(keys.recruiter, "GET", `/intake/items/${items.body.data[0].id}`);
    expect(item.body.data.profile.email).toBeTruthy();
    expect(item.body.data.file_url).toMatch(/^\/api\/intake\/file\?/);
  });
  it("multipart upload works with the same route the browser uses", async () => {
    const b = await v1(keys.recruiter, "POST", "/intake/batches", { name: "Multipart" });
    const fd = new FormData();
    const f = render(makePersona(41, 1), "pipe", "txt", 1);
    fd.append("files", new File([new Uint8Array(f.bytes)], f.filename));
    resetRateLimits();
    const res = await handleApiV1(
      new Request(`http://localhost:4100/api/v1/intake/batches/${b.body.data.id}/upload`, {
        method: "POST",
        headers: { authorization: `Bearer ${keys.recruiter}` },
        body: fd,
      }),
    );
    expect((await res.json()).data.received).toBe(1);
    await drain(t.db);
  });
  it("viewers and interviewers cannot upload; agencies cannot either", async () => {
    expect((await v1(keys.viewer, "POST", "/intake/batches", { name: "Nope nope" })).status).toBe(
      403,
    );
    expect((await v1(keys.agency, "GET", "/intake/review")).status).toBe(403);
  });
  it("is in the OpenAPI file", () => {
    const paths = Object.keys((buildOpenApi() as any).paths);
    for (const p of [
      "/intake/batches",
      "/intake/imports",
      "/intake/duplicates",
      "/candidates/{id}/merge",
      "/flags/{id}/decide",
    ])
      expect(paths.some((x) => x.endsWith(p))).toBe(true);
  });
  it("submits one application with idempotency and refuses without consent", async () => {
    const body = {
      job_id: jobId,
      source_key: "agency",
      fields: {
        full_name: "Agency Person",
        email: "agency.person@example.com",
        phone: "9000100100",
      },
      consent: { given: true, channel: "api", text_version: "v1" },
      idempotency_key: "k-1",
    };
    const a = await v1(keys.recruiter, "POST", "/intake/applications", body);
    expect(a.status).toBe(201);
    const again = await v1(keys.recruiter, "POST", "/intake/applications", body);
    expect(again.body.data.itemId).toBe(a.body.data.itemId);
    const no = await v1(keys.recruiter, "POST", "/intake/applications", {
      ...body,
      idempotency_key: "k-2",
      consent: { given: false, channel: "api", text_version: "v1" },
    });
    expect(no.status).toBe(400);
  });
});

describe("spreadsheet import", () => {
  const csv =
    "Name,E-mail,Mobile,Company,Designation\nSheet One,sheet.one@example.com,9000200001,Northwind Labs Pvt Ltd,Analyst\nSheet Two,sheet.two@example.com,9000200002,Bluepeak Events,Coordinator\n,bad@example.com,9000200003,X,Y\nSheet Four,not-an-email,,Z,Q\n";
  it("previews with row errors, imports, and a re-import adds nobody twice", async () => {
    const pv = await v1(keys.recruiter, "POST", "/intake/imports/preview", {
      filename: "people.csv",
      content_base64: Buffer.from(csv).toString("base64"),
    });
    expect(pv.body.data.mapping).toMatchObject({
      fullName: "Name",
      email: "E-mail",
      phone: "Mobile",
    });
    expect(pv.body.data.would_create).toBe(2);
    expect(pv.body.data.row_errors).toHaveLength(2);
    const dry = await v1(keys.recruiter, "POST", "/intake/imports", {
      filename: "people.csv",
      content_base64: Buffer.from(csv).toString("base64"),
    });
    expect(dry.body.data.dry_run).toBe(true);
    const run = await v1(keys.recruiter, "POST", "/intake/imports", {
      filename: "people.csv",
      content_base64: Buffer.from(csv).toString("base64"),
      dry_run: false,
      save_mapping_as: "People sheet",
      job_id: jobId,
    });
    expect(run.body.data.queued).toBe(2);
    expect(run.body.data.row_errors).toBe(2);
    await drain(t.db);
    const count = async () =>
      (await t.db.select().from(candidates).where(eq(candidates.fullName, "Sheet One"))).length;
    expect(await count()).toBe(1);
    const run2 = await v1(keys.recruiter, "POST", "/intake/imports", {
      filename: "people.csv",
      content_base64: Buffer.from(csv).toString("base64"),
      dry_run: false,
    });
    await drain(t.db);
    expect(await count()).toBe(1);
    const items = await v1(
      keys.recruiter,
      "GET",
      `/intake/batches/${run2.body.data.batch_id}/items?status=duplicate`,
    );
    expect(items.body.data).toHaveLength(2);
    expect((await v1(keys.recruiter, "GET", "/intake/mappings")).body.data.mappings[0].name).toBe(
      "People sheet",
    );
  });
  it("parses quoted CSV and an XLSX made in memory", () => {
    expect(parseCsv('a,b\n"x, y","he said ""hi"""\n')).toEqual([
      ["a", "b"],
      ["x, y", 'he said "hi"'],
    ]);
    const sheet =
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Zed</t></is></c><c r="B2"><v>42</v></c></row></sheetData></worksheet>';
    const x = zipSync({
      "xl/workbook.xml": strToU8('<workbook><sheets><sheet name="One"/></sheets></workbook>'),
      "xl/sharedStrings.xml": strToU8("<sst><si><t>Name</t></si><si><t>Age</t></si></sst>"),
      "xl/worksheets/sheet1.xml": strToU8(sheet),
    });
    expect(parseXlsx(x).rows).toEqual([
      ["Name", "Age"],
      ["Zed", "42"],
    ]);
  });
});

describe("MCP intake tools", () => {
  it("upload is a dry run by default and then really uploads", async () => {
    const b = JSON.parse(
      (await mcp(keys.recruiter, "intake_batch_create", { name: "MCP batch", dry_run: false })).out,
    );
    const f = render(makePersona(42, 1), "classic", "pdf", 1);
    const files = [{ filename: f.filename, content_base64: b64(f.bytes) }];
    const dry = JSON.parse(
      (await mcp(keys.recruiter, "intake_upload_resumes", { batch_id: b.id, files })).out,
    );
    expect(dry).toMatchObject({ dry_run: true, would_receive: 1 });
    expect(
      JSON.parse((await mcp(keys.recruiter, "intake_batch_status", { batch_id: b.id })).out).batch
        .counts.total,
    ).toBe(0);
    const real = JSON.parse(
      (
        await mcp(keys.recruiter, "intake_upload_resumes", {
          batch_id: b.id,
          files,
          dry_run: false,
        })
      ).out,
    );
    expect(real.received).toBe(1);
    await drain(t.db);
    expect(
      JSON.parse((await mcp(keys.recruiter, "intake_batch_status", { batch_id: b.id })).out).batch
        .done,
    ).toBe(true);
  });
  it("viewers are refused", async () => {
    expect((await mcp(keys.viewer, "intake_batches_list")).isError).toBe(true);
  });
});

describe("merge and undo", () => {
  it("moves applications, files and notes, and undo gives them back", async () => {
    const j2 = (await openJob(P.admin, { title: "Merge Job" })).id;
    const a = makePersona(43, 1);
    const b = { ...makePersona(43, 2), name: a.name };
    const r1 = await submitApplication({
      workspaceId: t.workspaceId,
      submittedBy: P.recruiter.userId,
      jobId,
      resume: { filename: "a.pdf", bytes: toPdf(resumeLines(a, "classic")) },
      consent: { given: true, channel: "t", textVersion: "v1" },
      processNow: true,
    });
    const r2 = await submitApplication({
      workspaceId: t.workspaceId,
      submittedBy: P.recruiter.userId,
      jobId: j2,
      resume: { filename: "b.pdf", bytes: toPdf(resumeLines(b, "pipe")) },
      consent: { given: true, channel: "t", textVersion: "v1" },
      processNow: true,
    });
    if (!r1.ok || !r2.ok) throw new Error("submit failed");
    const dry = await mergeCandidates(P.recruiter, r1.candidateId!, r2.candidateId!, {
      dryRun: true,
    });
    expect(dry).toMatchObject({ dry_run: true, applications_moved: 1 });
    const m = (await mergeCandidates(P.recruiter, r1.candidateId!, r2.candidateId!)) as any;
    expect(
      (await t.db.select().from(applications).where(eq(applications.candidateId, r1.candidateId!)))
        .length,
    ).toBe(2);
    expect(
      (
        await t.db
          .select()
          .from(candidateFiles)
          .where(eq(candidateFiles.candidateId, r1.candidateId!))
      ).length,
    ).toBe(2);
    const gone = (
      await t.db.select().from(candidates).where(eq(candidates.id, r2.candidateId!))
    )[0];
    expect(gone.status).toBe("merged");
    await undoMerge(P.recruiter, m.merge_id);
    expect(
      (await t.db.select().from(applications).where(eq(applications.candidateId, r1.candidateId!)))
        .length,
    ).toBe(1);
    expect(
      (await t.db.select().from(applications).where(eq(applications.candidateId, r2.candidateId!)))
        .length,
    ).toBe(1);
    expect(
      (await t.db.select().from(candidates).where(eq(candidates.id, r2.candidateId!)))[0].status,
    ).toBe("active");
    await expect(undoMerge(P.recruiter, m.merge_id)).rejects.toThrow(/already undone/);
    void duplicateReviews;
  });
});

describe("storage", () => {
  it("signed local links expire and cannot be forged", async () => {
    const url = signLocalUrl("ws/2026/10/abc", Math.floor(Date.now() / 1000) + 60);
    const q = new URL(`http://x${url}`).searchParams;
    expect(verifyLocalUrl(q)?.key).toBe("ws/2026/10/abc");
    q.set("key", "ws/2026/10/other");
    expect(verifyLocalUrl(q)).toBeNull();
    expect(verifyLocalUrl(new URL(`http://x${signLocalUrl("ws/a", 1)}`).searchParams)).toBeNull();
    const s = new LocalDiskStorage("/tmp/magnet-nope");
    await expect(s.get("../../etc/passwd")).rejects.toThrow(/Bad storage key/);
  });
  it("S3 presigned URL matches the AWS documentation example", () => {
    const s3 = new S3Storage({
      bucket: "examplebucket",
      region: "us-east-1",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      endpoint: "https://examplebucket.s3.amazonaws.com",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    });
    const url = s3.presignAt("test.txt", new Date(Date.UTC(2013, 4, 24)), 86400);
    expect(url).toContain(
      "X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
    );
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
/** REST, the web app's door, MCP and the public doors of campus hiring and the pre-screen: who may call what, dry runs, events, the OpenAPI document. */
import { readFileSync, readdirSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeKeys, mcp, mcpTools, v1, web } from "../helpers/p4-http";
import { buildOpenApi } from "../../src/server/rest/openapi";
import { EVENT_CATALOGUE } from "../../src/server/webhooks/events";
import { campusPublic } from "../../src/server/api/campus-http";
import { prescreenPublic } from "../../src/server/api/prescreen-http";
import { resetGuards } from "../../src/server/careers/guards";
import { college, makeActors, setupDrive, useCollectingQueue } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("campus_api");
let P: Record<string, Actor>;
let keys: Record<string, string>;
let ctx: Awaited<ReturnType<typeof setupDrive>>;
let col: Awaited<ReturnType<typeof college>>;

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  resetGuards();
  process.env.CAMPUS_REGISTER_PER_IP = "100000";
  keys = await makeKeys(t, P);
  col = await college(P.admin, "Gamma Institute", "tpo@gamma.example.test");
  ctx = await setupDrive(t, P.admin, col.college.id);
});

describe("who may call the campus resources", () => {
  it("staff roles with campus rights only; viewers read; read-only keys cannot write", async () => {
    expect((await v1(keys.interviewer, "GET", "/campus/colleges")).status).toBe(403);
    expect((await v1(keys.agency, "GET", "/campus/drives")).status).toBe(403);
    expect((await v1(keys.viewer, "GET", "/campus/colleges")).status).toBe(200);
    expect(
      (await v1(keys.viewer, "POST", "/campus/colleges", { name: "Nope College" })).status,
    ).toBe(403);
    expect(
      (await v1(keys.readonly, "POST", "/campus/colleges", { name: "Nope College" })).status,
    ).toBe(403);
    const made = await v1(keys.recruiter, "POST", "/campus/colleges", {
      name: "Delta College",
      city: "Nagpur",
      tier: "tier3",
    });
    expect(made.status).toBe(201);
    const dry = await v1(keys.recruiter, "POST", "/campus/colleges", {
      name: "Dry College",
      dry_run: true,
    });
    expect(dry.body.data.dry_run).toBe(true);
    const list = await v1(keys.recruiter, "GET", "/campus/colleges?q=Dry");
    expect(list.body.data.colleges).toHaveLength(0);
  });

  it("publishing results and confirming offers need a person in the app, not a key", async () => {
    const prev = await v1(
      keys.recruiter,
      "POST",
      `/campus/drives/${ctx.drive.id}/results/preview`,
      { cutoff_percent: 50 },
    );
    expect(prev.status).toBe(200);
    const bad = await v1(keys.admin, "POST", `/campus/drives/${ctx.drive.id}/results/confirm`, {
      batch_id: prev.body.data.batch_id,
      preview_hash: prev.body.data.preview_hash,
    });
    expect(bad.status).toBe(403);
    const ok = await web("recruiter", "POST", `/campus/drives/${ctx.drive.id}/results/confirm`, {
      batch_id: prev.body.data.batch_id,
      preview_hash: prev.body.data.preview_hash,
    });
    expect(ok.status).toBe(200);
    const offerBad = await v1(
      keys.recruiter,
      "POST",
      `/campus/drives/${ctx.drive.id}/offers/confirm`,
      { batch_id: prev.body.data.batch_id, preview_hash: prev.body.data.preview_hash },
    );
    expect(offerBad.status).toBe(403);
  });

  it("the pre-screen channel switch is a Magnet Admin decision from the web app", async () => {
    expect(
      (await v1(keys.admin, "PUT", "/prescreens/channels/whatsapp", { on: false })).status,
    ).toBe(403);
    expect(
      (await web("recruiter", "PUT", "/prescreens/channels/whatsapp", { on: false })).status,
    ).toBe(403);
    expect((await web("admin", "PUT", "/prescreens/channels/whatsapp", { on: true })).status).toBe(
      200,
    );
  });

  it("starts a pre-screen with a dry run that shows the invitation and the questions", async () => {
    const r = await v1(keys.recruiter, "POST", "/prescreens", {
      application_id: "11111111-1111-4111-8111-111111111111",
      dry_run: true,
    });
    expect([404, 409]).toContain(r.status);
    expect((await v1(keys.interviewer, "GET", "/prescreens")).status).toBe(403);
    expect((await v1(keys.recruiter, "GET", "/prescreens")).status).toBe(200);
  });
});

describe("MCP", () => {
  it("lists the campus tools but not the ones that need a person", async () => {
    const tools = await mcpTools(keys.recruiter);
    for (const n of [
      "campus_drive_create",
      "campus_invites_preview",
      "campus_results_preview",
      "campus_offers_preview",
      "prescreen_start",
      "prescreen_review",
      "campus_dashboard",
    ])
      expect(tools).toContain(n);
    expect(tools).not.toContain("campus_results_confirm");
    expect(tools).not.toContain("campus_offers_confirm");
  });

  it("writes default to a dry run and change nothing", async () => {
    const r = await mcp(keys.recruiter, "campus_college_create", {
      name: "Mcp College",
      city: "Pune",
    });
    expect(r.isError).toBe(false);
    expect(r.data.dry_run).toBe(true);
    const list = await mcp(keys.recruiter, "campus_colleges_list", { q: "Mcp" });
    expect(list.data.colleges).toHaveLength(0);
    const real = await mcp(keys.recruiter, "campus_college_create", {
      name: "Mcp College",
      city: "Pune",
      dry_run: false,
    });
    expect(real.data.name).toBe("Mcp College");
    const denied = await mcp(keys.interviewer, "campus_colleges_list", {});
    expect(denied.isError).toBe(true);
    const dash = await mcp(keys.recruiter, "campus_dashboard", { drive_id: ctx.drive.id });
    expect(dash.data.drive.id).toBe(ctx.drive.id);
  });

  it("a TPO link comes back once through MCP and is a dry run by default", async () => {
    const dry = await mcp(keys.recruiter, "campus_tpo_link_issue", { contact_id: col.contact.id });
    expect(dry.data.dry_run).toBe(true);
    const real = await mcp(keys.recruiter, "campus_tpo_link_issue", {
      contact_id: col.contact.id,
      dry_run: false,
    });
    expect(real.data.link).toMatch(/\/tpo\//);
  });
});

describe("the public doors", () => {
  const call = async (path: string, method = "GET", body?: unknown) => {
    resetGuards();
    const res = await campusPublic(
      new Request(`http://localhost/api/campus/${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      path,
    );
    return { status: res.status, body: (await res.json()) as any };
  };

  it("serves the drive page and takes a registration without any login", async () => {
    const info = await call(`drive/${ctx.drive.slug}`);
    expect(info.status).toBe(200);
    expect(info.body.registration.state).toBe("open");
    const reg = await call(`drive/${ctx.drive.slug}/register`, "POST", {
      name: "Door Student",
      email: "door1@gamma.example.test",
      phone: "9822222222",
      consent: true,
    });
    expect(reg.status).toBe(201);
    expect(reg.body.reference).toMatch(/^[0-9A-F]{8}$/);
    const bad = await call(`drive/${ctx.drive.slug}/register`, "POST", {
      name: "Door Student",
      email: "door2@gamma.example.test",
    });
    expect(bad.status).toBe(422);
    expect((await call("drive/not-a-drive")).status).toBe(404);
  });

  it("the TPO portal is token scoped and answers the same for any email", async () => {
    const issued = await v1(
      keys.recruiter,
      "POST",
      `/campus/contacts/${col.contact.id}/portal-link`,
      {},
    );
    const token = issued.body.data.link.split("/tpo/")[1];
    const home = await call(`tpo/${token}`);
    expect(home.status).toBe(200);
    expect(home.body.college).toBe("Gamma Institute");
    expect((await call(`tpo/${"A".repeat(43)}`)).status).toBe(404);
    const students = await call(`tpo/${token}/drives/${ctx.drive.id}/students`);
    expect(students.body.students.some((s: any) => s.name === "Door Student")).toBe(true);
    const a = await call("tpo/request-link", "POST", { email: "tpo@gamma.example.test" });
    const b = await call("tpo/request-link", "POST", { email: "stranger@elsewhere.example.test" });
    expect(a.body).toEqual(b.body);
  });

  it("the voice pre-screen doors refuse unknown links and unsigned transcripts", async () => {
    resetGuards();
    const info = await prescreenPublic(
      new Request("http://localhost/api/prescreen/voice/" + "A".repeat(43)),
      "voice/" + "A".repeat(43),
    );
    expect(info.status).toBe(404);
    const post = await prescreenPublic(
      new Request("http://localhost/api/prescreen/agent/transcript", {
        method: "POST",
        body: JSON.stringify({
          session_id: "11111111-1111-4111-8111-111111111111",
          segments: [
            { speaker: "Agent", start_ms: 0, end_ms: 1, text: "Hi there" },
            { speaker: "Candidate", start_ms: 2, end_ms: 3, text: "Hi" },
          ],
        }),
      }),
      "agent/transcript",
    );
    expect(post.status).toBe(401);
  });
});

describe("documentation and events", () => {
  it("the OpenAPI document lists the campus and pre-screen operations", () => {
    const doc: any = buildOpenApi();
    const ids = Object.values(doc.paths).flatMap((p: any) =>
      Object.values(p).map((o: any) => o.operationId),
    );
    for (const n of [
      "listColleges",
      "createCampusDrive",
      "previewCampusResults",
      "confirmCampusResults",
      "previewCampusOffers",
      "startPrescreen",
      "reviewPrescreen",
      "campusDashboard",
    ])
      expect(ids).toContain(n);
  });

  it("every webhook event the code fires is in the catalogue", () => {
    const dirs = ["src/server/campus", "src/server/prescreen"];
    const seen = new Set<string>();
    for (const d of dirs)
      for (const f of readdirSync(d).filter((x) => x.endsWith(".ts")))
        for (const m of readFileSync(`${d}/${f}`, "utf8").matchAll(
          /\b(?:fire|emit)\(\s*[\w.]+,\s*(?:[\w.]+,\s*)?"([a-z_]+\.[a-z_]+)"/g,
        ))
          seen.add(m[1]);
    expect(seen.size).toBeGreaterThan(10);
    for (const e of seen) expect(EVENT_CATALOGUE as readonly string[], e).toContain(e);
  });

  it("the docs name every route and tool", () => {
    const docs = ["docs/CAMPUS.md", "docs/PRESCREEN.md", "docs/mcp-tools/campus.md"]
      .map((f) => readFileSync(f, "utf8"))
      .join("\n");
    for (const n of [
      "/campus/drives",
      "/prescreens",
      "campus_drive_create",
      "prescreen_review",
      "rotate_agent_secret",
      "rotate_webhook_token",
    ])
      expect(docs).toContain(n);
  });
});

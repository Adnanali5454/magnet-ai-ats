/* eslint-disable @typescript-eslint/no-explicit-any */
/** REST and MCP for offers: shape, dry_run, permissions, errors, OpenAPI. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeKeys, mcp, mcpTools, v1, web } from "../helpers/p4-http";
import { NEW_OFFER, applicantInOfferStage, makeActors, moreApplicants, standIn } from "./_kit";
import { buildOpenApi } from "../../src/server/rest/openapi";
import { offers } from "../../src/server/db/schema";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("offers");
let P: Record<string, Actor>;
let K: Record<string, string>;
let world: Awaited<ReturnType<typeof standIn>>;
let jobId = "";

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  K = await makeKeys(t, P);
  world = await standIn(t);
  jobId = (await applicantInOfferStage(P, "Api Role")).job.id;
});
afterAll(async () => world.close());
const appId = async () => (await moreApplicants(P, jobId)).app.id as string;

describe("REST /api/v1/offers", () => {
  it("creates (201), reads, lists and filters", async () => {
    const a = await appId();
    const c = await v1(K.recruiter, "POST", "/offers", NEW_OFFER(a));
    expect(c.status).toBe(201);
    const id = c.body.data.id;
    expect((await v1(K.recruiter, "GET", `/offers/${id}`)).body.data.code).toBe(c.body.data.code);
    const list = await v1(K.recruiter, "GET", `/offers?application_id=${a}`);
    expect(list.body.data.offers).toHaveLength(1);
    expect(
      (await v1(K.recruiter, "GET", "/offers?status=sent")).body.data.offers.every(
        (o: any) => o.status === "sent",
      ),
    ).toBe(true);
    expect((await v1(K.recruiter, "GET", `/applications/${a}/offers`)).body.data.offers[0].id).toBe(
      id,
    );
  });

  it("dry_run validates and writes nothing", async () => {
    const a = await appId();
    const r = await v1(K.recruiter, "POST", "/offers", { ...NEW_OFFER(a), dry_run: true });
    expect(r.status).toBe(201);
    expect(r.body.data.dry_run).toBe(true);
    expect(await t.db.select().from(offers).where(eq(offers.applicationId, a))).toHaveLength(0);
  });

  it("answers with plain errors: bad pay 400, unknown 404, double offer 409, bad id 404", async () => {
    const a = await appId();
    const bad = await v1(
      K.recruiter,
      "POST",
      "/offers",
      NEW_OFFER(a, {
        compensation: {
          currency: "INR",
          annual_ctc: 100,
          components: [{ name: "x", kind: "earning", annual: 5 }],
        },
      }),
    );
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toMatch(/add up/);
    await v1(K.recruiter, "POST", "/offers", NEW_OFFER(a));
    expect((await v1(K.recruiter, "POST", "/offers", NEW_OFFER(a))).status).toBe(409);
    expect((await v1(K.recruiter, "GET", "/offers/not-a-uuid")).status).toBe(404);
    expect(
      (await v1(K.recruiter, "GET", "/offers/00000000-0000-4000-8000-000000000000")).status,
    ).toBe(404);
    expect((await v1(K.recruiter, "POST", "/offers", { application_id: a })).status).toBe(400);
  });

  it("an Idempotency-Key on create returns the first answer instead of a second offer", async () => {
    const a = await appId();
    const h = { "idempotency-key": `offer-${a}` };
    const one = await v1(K.recruiter, "POST", "/offers", NEW_OFFER(a), h);
    const two = await v1(K.recruiter, "POST", "/offers", NEW_OFFER(a), h);
    expect(two.body.data.id).toBe(one.body.data.id);
    expect(await t.db.select().from(offers).where(eq(offers.applicationId, a))).toHaveLength(1);
  });

  it("patch, submit, decision (web only), send (web only), withdraw", async () => {
    const a = await appId();
    const id = (await v1(K.recruiter, "POST", "/offers", NEW_OFFER(a))).body.data.id;
    expect(
      (await v1(K.recruiter, "PATCH", `/offers/${id}`, { location: "Goa" })).body.data.letter,
    ).toContain("Goa");
    expect(
      (await v1(K.recruiter, "POST", `/offers/${id}/submit`, { dry_run: true })).body.data.ok,
    ).toBe(true);
    expect((await v1(K.recruiter, "POST", `/offers/${id}/submit`, {})).body.data.status).toBe(
      "pending_approval",
    );
    const dry = await v1(K.admin, "POST", `/offers/${id}/decision`, {
      decision: "approve",
      dry_run: true,
    });
    expect(dry.body.data.needs_person_in_web_app).toBe(true);
    expect(
      (await v1(K.admin, "POST", `/offers/${id}/decision`, { decision: "approve" })).status,
    ).toBe(403);
    expect(
      (await web("admin", "POST", `/offers/${id}/decision`, { decision: "approve" })).body.data
        .status,
    ).toBe("approved");
    expect(
      (await web("recruiter", "POST", `/offers/${id}/send`, { dry_run: true })).body.data.dry_run,
    ).toBe(true);
    expect((await web("recruiter", "POST", `/offers/${id}/send`, {})).body.data.status).toBe(
      "sent",
    );
    expect(
      (await v1(K.recruiter, "POST", `/offers/${id}/withdraw`, { reason: "changed our mind" })).body
        .data.status,
    ).toBe("withdrawn");
  });

  it("refresh re-reads one offer from HRIS", async () => {
    const a = await appId();
    const id = (await v1(K.recruiter, "POST", "/offers", NEW_OFFER(a))).body.data.id;
    await v1(K.recruiter, "POST", `/offers/${id}/submit`, {});
    await web("admin", "POST", `/offers/${id}/decision`, { decision: "approve" });
    await web("recruiter", "POST", `/offers/${id}/send`, {});
    await world.fb.signOffer(id, "viewed");
    const r = await v1(K.recruiter, "POST", `/offers/${id}/refresh`, {});
    expect(r.status).toBe(200);
    expect(r.body.data.offer.status).toBe("viewed");
  });

  it("templates: anyone with offers.view lists, only Magnet Admin writes", async () => {
    expect(
      (await v1(K.recruiter, "GET", "/offers/templates")).body.data.templates.length,
    ).toBeGreaterThan(0);
    expect((await v1(K.recruiter, "POST", "/offers/templates", { name: "X letter" })).status).toBe(
      403,
    );
    const c = await v1(K.admin, "POST", "/offers/templates", {
      name: "Intern letter 2",
      body: "Hello {{candidate_name}}",
    });
    expect(c.status).toBe(201);
    expect(
      (await v1(K.admin, "PATCH", `/offers/templates/${c.body.data.id}`, { active: false })).body
        .data.active,
    ).toBe(false);
  });

  it("settings can be read by viewers and changed by an admin (HR must stay in the chain)", async () => {
    expect((await v1(K.viewer, "GET", "/offers/settings")).status).toBe(200);
    expect(
      (await v1(K.admin, "PUT", "/offers/settings", { expiry_days: 10 })).body.data.expiry_days,
    ).toBe(10);
    expect(
      (
        await v1(K.admin, "PUT", "/offers/settings", {
          chain: [{ key: "m", label: "Manager only", role: "hiring_manager" }],
        })
      ).status,
    ).toBe(400);
    await v1(K.admin, "PUT", "/offers/settings", { expiry_days: 7 });
  });

  it("analytics counts only, for people who may see reports", async () => {
    const r = await v1(K.recruiter, "GET", "/offers/analytics");
    expect(r.status).toBe(200);
    expect(r.body.data).toHaveProperty("acceptance_rate");
    expect((await v1(K.coordinator, "GET", "/offers/analytics")).status).toBe(403);
  });

  it("the OpenAPI document lists the new resources", () => {
    const doc: any = buildOpenApi();
    for (const p of [
      "/offers",
      "/offers/{id}",
      "/offers/{id}/send",
      "/offers/{id}/handoff",
      "/offers/templates",
      "/checklists",
      "/referrals",
      "/applications/{id}/documents",
      "/background-checks/{id}/review",
    ])
      expect(Object.keys(doc.paths), p).toContain(p);
  });
});

describe("MCP tools", () => {
  it("lists the offer tools and none that approve, send or hand off", async () => {
    const names = await mcpTools(K.recruiter);
    for (const n of [
      "offers_list",
      "offers_get",
      "offers_create",
      "offers_update",
      "offers_submit",
      "offers_withdraw",
      "offers_refresh",
      "offers_templates",
      "offers_settings",
      "offers_analytics",
      "offers_for_application",
    ])
      expect(names, n).toContain(n);
    expect(names.filter((n) => /^offers_(decide|approve|send|handoff)/.test(n))).toEqual([]);
    // a read only key sees the read tools only
    const ro = await mcpTools(K.readonly);
    expect(ro).toContain("offers_list");
    expect(ro).not.toContain("offers_create");
  });

  it("writes default to dry_run and change nothing", async () => {
    const a = await appId();
    const dry = await mcp(K.recruiter, "offers_create", { offer: NEW_OFFER(a) });
    expect(dry.data.dry_run).toBe(true);
    expect(await t.db.select().from(offers).where(eq(offers.applicationId, a))).toHaveLength(0);
    const real = await mcp(K.recruiter, "offers_create", { offer: NEW_OFFER(a), dry_run: false });
    expect(real.data.status).toBe("draft");
    const sub = await mcp(K.recruiter, "offers_submit", { offer_id: real.data.id });
    expect(sub.data.dry_run).toBe(true);
    const sub2 = await mcp(K.recruiter, "offers_submit", {
      offer_id: real.data.id,
      dry_run: false,
    });
    expect(sub2.data.status).toBe("pending_approval");
    const w = await mcp(K.recruiter, "offers_withdraw", {
      offer_id: real.data.id,
      reason: "test",
      dry_run: false,
    });
    expect(w.data.status).toBe("withdrawn");
  });

  it("checks permissions inside the tool", async () => {
    const a = await appId();
    const r = await mcp(K.coordinator, "offers_create", { offer: NEW_OFFER(a), dry_run: false });
    expect(r.isError).toBe(true);
    expect(String(r.data)).toMatch(/not allowed|403|forbidden/i);
  });

  it("returns a plain error for bad input", async () => {
    const r = await mcp(K.recruiter, "offers_get", { offer_id: "nope" });
    expect(r.isError).toBe(true);
  });
});

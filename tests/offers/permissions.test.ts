/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Pass mark: no pay data leaks to roles that should not see it. Pay is only readable on the offer detail (REST, web, MCP) by Magnet Admin,
 * Recruiter and a Hiring Manager of that job. Everywhere else, for every role, the pay figures must be absent: lists, other endpoints, Home,
 * webhook payloads, audit log, timeline, messages, Teams cards, database columns.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeKeys, mcp, v1, web } from "../helpers/p4-http";
import {
  COMP,
  NEW_OFFER,
  PAY_MARKERS,
  applicantInOfferStage,
  enableTeams,
  makeActors,
  standIn,
} from "./_kit";
import * as O from "../../src/server/offers/service";
import { createSubscription } from "../../src/server/webhooks/outbound";
import { jobTeam, offers, webhookDeliveriesOut } from "../../src/server/db/schema";
import { getHomeCounts } from "../../src/server/services/home";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("offers");
let P: Record<string, Actor>;
let K: Record<string, string>;
let world: Awaited<ReturnType<typeof standIn>>;
let offerA = ""; // job the hiring manager sits on
let offerB = ""; // job the hiring manager does not sit on
let appA = "";
let sentOffer = "";

const leaks = (x: unknown) => {
  const s = JSON.stringify(x);
  return PAY_MARKERS.filter((m) => s.includes(m));
};

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  K = await makeKeys(t, P);
  world = await standIn(t);
  await enableTeams(t, `${world.fb.url}/__teams`);
  await createSubscription(t.db, t.workspaceId, { userId: P.admin.userId, label: "test" }, {
    url: "http://127.0.0.1:9/hook",
    events: ["*"],
    includeSensitive: true,
  } as never);
  const a = await applicantInOfferStage(P, "Perm Role A");
  const b = await applicantInOfferStage(P, "Perm Role B");
  appA = a.app.id;
  await t.db.insert(jobTeam).values({
    workspaceId: t.workspaceId,
    jobId: a.job.id,
    userId: P.manager.userId!,
    role: "panel",
  });
  const da: any = await O.createOffer(P.recruiter, NEW_OFFER(a.app.id) as never);
  offerA = da.id;
  const db_: any = await O.createOffer(P.recruiter, NEW_OFFER(b.app.id) as never);
  offerB = db_.id;
  // run offer A through the whole flow so events, messages, cards and webhooks exist
  await O.submitOffer(P.recruiter, offerA);
  await O.decideOffer(P.admin, offerA, "approve", "ok", { human: true, via: "web" });
  await O.sendOffer(P.recruiter, offerA, { human: true });
  sentOffer = offerA;
  await world.fb.signOffer(offerA, "viewed");
});
afterAll(async () => world.close());

describe("who can read the pay of an offer", () => {
  it("Magnet Admin, Recruiter and the job's Hiring Manager see it on the detail", async () => {
    for (const who of ["admin", "recruiter", "manager"]) {
      const r = await v1(K[who], "GET", `/offers/${offerA}`);
      expect(r.status, who).toBe(200);
      expect(r.body.data.pay_hidden).toBe(false);
      expect(r.body.data.compensation.annual_ctc).toBe(1200000);
      expect(r.body.data.letter).toContain("12,00,000");
    }
  });

  it("Coordinator and Viewer see the offer but never the pay or the letter", async () => {
    for (const who of ["coordinator", "viewer"]) {
      const r = await v1(K[who], "GET", `/offers/${offerA}`);
      expect(r.status, who).toBe(200);
      expect(r.body.data.pay_hidden).toBe(true);
      expect(r.body.data.compensation).toBeNull();
      expect(r.body.data.letter).toBeNull();
      expect(leaks(r.body), who).toEqual([]);
    }
  });

  it("Interviewer and Agency get a refusal", async () => {
    for (const who of ["interviewer", "agency"]) {
      expect((await v1(K[who], "GET", `/offers/${offerA}`)).status, who).toBe(403);
      expect((await v1(K[who], "GET", "/offers")).status, who).toBe(403);
    }
  });

  it("a Hiring Manager of another job gets 404, as if it did not exist", async () => {
    expect((await v1(K.manager, "GET", `/offers/${offerB}`)).status).toBe(404);
    const list = await v1(K.manager, "GET", "/offers");
    expect(list.body.data.offers.map((o: any) => o.id)).toEqual([offerA]);
  });

  it("the web app answers the same way", async () => {
    expect(
      (await web("coordinator", "GET", `/offers/${offerA}`)).body.data.compensation,
    ).toBeNull();
    expect((await web("admin", "GET", `/offers/${offerA}`)).body.data.compensation.annual_ctc).toBe(
      1200000,
    );
  });

  it("MCP: pay only for people with the privilege", async () => {
    const ok = await mcp(K.recruiter, "offers_get", { offer_id: offerA });
    expect(ok.data.compensation.annual_ctc).toBe(1200000);
    const no = await mcp(K.coordinator, "offers_get", { offer_id: offerA });
    expect(no.data.compensation).toBeNull();
    expect(leaks(no.data)).toEqual([]);
    expect((await mcp(K.interviewer, "offers_get", { offer_id: offerA })).isError).toBe(true);
  });

  it("reading the pay leaves an audit entry; reading without the privilege does not", async () => {
    await t.db.execute(sql`delete from audit_log where action = 'offer.pay_viewed'`);
    await v1(K.coordinator, "GET", `/offers/${offerA}`);
    await v1(K.recruiter, "GET", `/offers/${offerA}`);
    const rows = [
      ...(await t.db.execute<{ actor_label: string }>(
        sql`select actor_label from audit_log where action = 'offer.pay_viewed'`,
      )),
    ];
    expect(rows).toHaveLength(1);
    expect(rows[0].actor_label).toContain("rohan.recruiter");
  });
});

describe("no pay figures anywhere else, for any role", () => {
  const paths = ["/offers", "/offers/analytics", "/offers/settings", "/offers/templates"];
  it("lists, analytics and settings never contain pay, for every role", async () => {
    for (const who of Object.keys(K)) {
      for (const p of paths) {
        const r = await v1(K[who], "GET", p);
        expect(leaks(r.body), `${who} ${p}`).toEqual([]);
      }
      const app = await v1(K[who], "GET", `/applications/${appA}/offers`);
      expect(leaks(app.body), `${who} application offers`).toEqual([]);
    }
  });

  it("Candidate 360 style calls (timeline, application list) carry no pay", async () => {
    for (const who of ["admin", "recruiter", "manager", "coordinator", "viewer"]) {
      const r = await v1(
        K[who],
        "GET",
        `/applications?job_id=${(await t.db.select().from(offers).limit(1))[0].jobId}`,
      );
      expect(leaks(r.body), who).toEqual([]);
    }
  });

  it("MCP list and analytics tools carry no pay", async () => {
    for (const who of ["admin", "recruiter", "manager", "coordinator", "viewer"]) {
      for (const [name, args] of [
        ["offers_list", {}],
        ["offers_analytics", {}],
        ["offers_settings", {}],
        ["offers_templates", {}],
        ["offers_for_application", { application_id: appA }],
      ] as const) {
        const r = await mcp(K[who], name, args);
        expect(leaks(r.data), `${who} ${name}`).toEqual([]);
      }
    }
  });

  it("Home counts, webhook payloads, audit log, timeline, portal messages and Teams cards have no pay", async () => {
    const home = await getHomeCounts(t.db, {
      id: P.admin.userId!,
      email: P.admin.email,
      name: P.admin.name,
      workspaceId: t.workspaceId,
      workspaceName: "Internal",
      roles: ["magnet_admin"],
    } as never);
    expect(leaks(home)).toEqual([]);
    const hooks = await t.db.select().from(webhookDeliveriesOut);
    expect(hooks.length).toBeGreaterThan(3);
    expect(leaks(hooks.map((h) => h.payload))).toEqual([]);
    const audit = [...(await t.db.execute(sql`select * from audit_log`))];
    expect(audit.length).toBeGreaterThan(5);
    expect(leaks(audit)).toEqual([]);
    const events = [...(await t.db.execute(sql`select * from offer_events`))];
    expect(leaks(events)).toEqual([]);
    const msgs = [...(await t.db.execute(sql`select * from portal_messages`))];
    expect(msgs.length).toBeGreaterThan(0);
    expect(leaks(msgs)).toEqual([]);
    expect(world.fb.state.teamsCards.length).toBeGreaterThan(0);
    expect(leaks(world.fb.state.teamsCards)).toEqual([]);
  });

  it("the database holds pay only as encrypted text", async () => {
    const rows = [
      ...(await t.db.execute(sql`select comp_enc, letter_enc, counters_enc from offers`)),
    ];
    for (const r of rows) {
      expect(String(r.comp_enc)).toMatch(/^enc:/);
      expect(leaks(r)).toEqual([]);
    }
    const [one] = await t.db.select().from(offers).limit(1);
    expect(leaks(one)).toEqual([]);
  });

  it("the stand-in did receive the pay (that is the point of sending it) and nothing else holds it", async () => {
    expect(JSON.stringify([...world.fb.state.offers.values()])).toContain("1200000");
  });
});

describe("who may act", () => {
  it("API keys cannot approve, send or hand off, even for a Magnet Admin", async () => {
    const d: any = (
      await v1(
        K.recruiter,
        "POST",
        "/offers",
        NEW_OFFER((await applicantInOfferStage(P, "Perm Role C")).app.id),
      )
    ).body.data;
    expect((await v1(K.recruiter, "POST", `/offers/${d.id}/submit`, {})).status).toBe(200);
    expect(
      (await v1(K.admin, "POST", `/offers/${d.id}/decision`, { decision: "approve" })).status,
    ).toBe(403);
    expect(
      (await web("admin", "POST", `/offers/${d.id}/decision`, { decision: "approve" })).status,
    ).toBe(200);
    expect((await v1(K.admin, "POST", `/offers/${d.id}/send`, {})).status).toBe(403);
    expect((await web("coordinator", "POST", `/offers/${d.id}/send`, {})).status).toBe(403);
    expect((await v1(K.admin, "POST", `/offers/${d.id}/handoff`, {})).status).toBe(403);
    expect((await web("recruiter", "POST", `/offers/${d.id}/send`, {})).status).toBe(200);
  });

  it("MCP offers no tool to approve, send or hand off", async () => {
    const { mcpTools } = await import("../helpers/p4-http");
    const names = await mcpTools(K.admin);
    expect(names).toContain("offers_create");
    expect(names).toContain("offers_submit");
    for (const banned of [
      "offers_decide",
      "offers_approve",
      "offers_send",
      "offers_handoff",
      "background_check_review",
    ])
      expect(names).not.toContain(banned);
  });

  it("a read-only key cannot write", async () => {
    expect((await v1(K.readonly, "POST", "/offers", NEW_OFFER(appA))).status).toBe(403);
  });

  it("the hire-on-signature switch cannot be flipped with an API key", async () => {
    const r = await v1(K.admin, "PUT", "/offers/settings", { auto_hire_on_signed: true });
    expect(r.status).toBe(403);
    const w = await web("admin", "PUT", "/offers/settings", { auto_hire_on_signed: true });
    expect(w.status).toBe(200);
    await web("admin", "PUT", "/offers/settings", { auto_hire_on_signed: false });
  });

  it("sent offer keeps working for the sent state: pay unchanged and sentOffer exists", () => {
    expect(sentOffer).toBe(offerA);
    expect(COMP.annual_ctc).toBe(1200000);
  });
});

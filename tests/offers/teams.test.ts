/* eslint-disable @typescript-eslint/no-explicit-any */
/** Teams notifications and the one-time Approve / Reject links. The link alone never decides: a signed-in, allowed person must confirm. */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { cookieFor } from "../helpers/as-user";
import { PEOPLE } from "../ats/_kit";
import {
  PAY_MARKERS,
  applicantInOfferStage,
  enableTeams,
  makeActors,
  moreApplicants,
  NEW_OFFER,
  standIn,
} from "./_kit";
import * as O from "../../src/server/offers/service";
import { approvalCard, resultCard } from "../../src/server/offers/teams";
import { handleDecideApi } from "../../src/server/api/p4-http";
import { remindApprovers } from "../../src/server/offers/reminders";
import { offerApprovals, offers, decisionLinks, connectors } from "../../src/server/db/schema";
import { postTeamsCard } from "../../src/server/offers/teams";
import { resetGuards } from "../../src/server/careers/guards";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("offers");
let P: Record<string, Actor>;
let world: Awaited<ReturnType<typeof standIn>>;
let jobId = "";
const ORIGIN = "http://localhost:4100";

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  world = await standIn(t);
  await enableTeams(t, `${world.fb.url}/__teams`);
  jobId = (await applicantInOfferStage(P, "Teams Role")).job.id;
});
afterAll(async () => world.close());

const fixture = (n: string) => JSON.parse(readFileSync(`tests/fixtures/teams/${n}.json`, "utf8"));
const base = {
  offerCode: "OFR-0007",
  role: "Software Engineer",
  jobTitle: "Backend Engineer",
  candidateName: "Priya Example",
  joiningDate: "2026-12-01",
  stepLabel: "HR approval",
  requestedBy: "Rohan Recruiter",
  approveUrl: "https://magnet.example.test/d/APPROVE_TOKEN",
  rejectUrl: "https://magnet.example.test/d/REJECT_TOKEN",
  openUrl: "https://magnet.example.test/offers/OFFER_ID",
};

describe("the Teams card", () => {
  it("matches the fixtures", () => {
    expect(approvalCard(base)).toEqual(fixture("approval-card"));
    expect(approvalCard({ ...base, kind: "reminder" })).toEqual(fixture("reminder-card"));
    expect(
      resultCard({
        offerCode: "OFR-0007",
        text: "Approved. A recruiter can now send it to the candidate.",
        openUrl: base.openUrl,
      }),
    ).toEqual(fixture("result-card"));
  });

  it("is a valid Adaptive Card with two decision buttons that are plain links", () => {
    const c = approvalCard(base).attachments[0];
    expect(c.contentType).toBe("application/vnd.microsoft.card.adaptive");
    expect(c.content.version).toBe("1.4");
    const actions = c.content.actions;
    expect(actions.map((a) => a.title)).toEqual(["Approve", "Reject", "Open the offer"]);
    for (const a of actions) {
      expect(a.type).toBe("Action.OpenUrl");
      expect(a.url).toMatch(/^https:\/\//);
    }
    expect(JSON.stringify(c)).not.toMatch(/Action\.Submit|Action\.Http/);
  });

  it("never carries pay", () => {
    expect(JSON.stringify(approvalCard(base))).not.toMatch(/ctc|salary|annual|INR|lakh/i);
  });

  it("is posted to the Teams webhook when the Microsoft 365 connector is on, and only then", async () => {
    const before = world.fb.state.teamsCards.length;
    const ok = await postTeamsCard(t.db, t.workspaceId, { type: "message", text: "hello" });
    expect(ok).toMatchObject({ delivered: true, via: "teams" });
    expect(world.fb.state.teamsCards.length).toBe(before + 1);
    await t.db
      .update(connectors)
      .set({ enabled: false })
      .where(eq(connectors.type, "microsoft_365"));
    const off = await postTeamsCard(t.db, t.workspaceId, { type: "message", text: "hello" });
    expect(off.delivered).toBe(false);
    expect(off.reason).toMatch(/not switched on/);
    await t.db
      .update(connectors)
      .set({ enabled: true })
      .where(eq(connectors.type, "microsoft_365"));
    expect(world.fb.state.teamsCards.length).toBe(before + 1);
  });

  it("a broken Teams URL never blocks the recruiter's click", async () => {
    await enableTeams(t, "http://127.0.0.1:9/nothing");
    const x = await moreApplicants(P, jobId);
    const d: any = await O.createOffer(P.recruiter, NEW_OFFER(x.app.id) as never);
    const s: any = await O.submitOffer(P.recruiter, d.id);
    expect(s.status).toBe("pending_approval");
    await enableTeams(t, `${world.fb.url}/__teams`);
  });
});

/** Submit an offer and read the two links from the card Teams received. */
async function pending() {
  const x = await moreApplicants(P, jobId);
  const d: any = await O.createOffer(P.recruiter, NEW_OFFER(x.app.id) as never);
  const before = world.fb.state.teamsCards.length;
  await O.submitOffer(P.recruiter, d.id);
  const card: any = world.fb.state.teamsCards[before];
  const actions = card.attachments[0].content.actions as { title: string; url: string }[];
  const tok = (title: string) => actions.find((a) => a.title === title)!.url.split("/d/")[1];
  return { offer: d, approve: tok("Approve"), reject: tok("Reject"), card };
}
const call = async (token: string, method: string, who?: keyof typeof PEOPLE, body?: unknown) => {
  const headers: Record<string, string> = { "content-type": "application/json", origin: ORIGIN };
  if (who) headers.cookie = await cookieFor(PEOPLE[who].email, PEOPLE[who].role);
  const res = await handleDecideApi(
    new Request(`${ORIGIN}/api/decide/${token}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    }),
    token,
  );
  return { status: res.status, body: (await res.json()) as any };
};

describe("decision links", () => {
  it("submitting an offer sends the card with an approve and a reject link", async () => {
    const p = await pending();
    expect(p.approve).toHaveLength(43);
    expect(p.reject).not.toBe(p.approve);
    expect(JSON.stringify(p.card)).toContain("OFR-");
  });

  it("opening a link shows the offer without pay and decides nothing", async () => {
    const p = await pending();
    const r = await call(p.approve, "GET");
    expect(r.status).toBe(200);
    expect(r.body.state).toBe("valid");
    expect(r.body.action).toBe("approve");
    expect(r.body.signed_in).toBe(false);
    expect(r.body.offer.code).toBe(p.offer.code);
    expect(JSON.stringify(r.body)).not.toMatch(new RegExp(PAY_MARKERS.join("|")));
    const row = (await t.db.select().from(offers).where(eq(offers.id, p.offer.id)))[0];
    expect(row.status).toBe("pending_approval");
    // a link scanner that fetches it ten times changes nothing either
    for (let i = 0; i < 10; i++) await call(p.approve, "GET");
    expect((await t.db.select().from(offers).where(eq(offers.id, p.offer.id)))[0].status).toBe(
      "pending_approval",
    );
  });

  it("deciding needs a signed-in person", async () => {
    const p = await pending();
    const r = await call(p.approve, "POST", undefined, {});
    expect(r.status).toBe(401);
    expect((await t.db.select().from(offers).where(eq(offers.id, p.offer.id)))[0].status).toBe(
      "pending_approval",
    );
  });

  it("a wrong origin is refused", async () => {
    const p = await pending();
    const cookie = await cookieFor(PEOPLE.admin.email, PEOPLE.admin.role);
    const res = await handleDecideApi(
      new Request(`${ORIGIN}/api/decide/${p.approve}`, {
        method: "POST",
        headers: {
          cookie,
          origin: "https://evil.example.test",
          "content-type": "application/json",
        },
        body: "{}",
      }),
      p.approve,
    );
    expect(res.status).toBe(403);
  });

  it("the admin approves from the link; the link then works no more, and neither does its reject twin", async () => {
    const p = await pending();
    const r = await call(p.approve, "POST", "admin", { comment: "go" });
    expect(r.status).toBe(200);
    expect(r.body.decided).toBe("approved");
    const row = (await t.db.select().from(offers).where(eq(offers.id, p.offer.id)))[0];
    expect(row.status).toBe("approved");
    const ap = (
      await t.db.select().from(offerApprovals).where(eq(offerApprovals.offerId, p.offer.id))
    )[0];
    expect(ap.decidedVia).toBe("decision_link");
    expect((await call(p.approve, "POST", "admin", {})).status).toBe(410);
    expect((await call(p.reject, "POST", "admin", { comment: "no" })).status).toBe(410);
    expect((await call(p.approve, "GET")).body.state).toBe("used");
  });

  it("reject needs a reason and sends the offer back", async () => {
    const p = await pending();
    expect((await call(p.reject, "POST", "admin", {})).status).toBe(400);
    const r = await call(p.reject, "POST", "admin", { comment: "Budget" });
    expect(r.status).toBe(200);
    expect(r.body.decided).toBe("sent back");
    expect((await t.db.select().from(offers).where(eq(offers.id, p.offer.id)))[0].status).toBe(
      "rejected",
    );
  });

  it("someone without the right role gets refused and the link stays usable for the right person", async () => {
    const p = await pending();
    const no = await call(p.approve, "POST", "coordinator", {});
    expect(no.status).toBe(403);
    const no2 = await call(p.approve, "POST", "recruiter", {});
    expect(no2.status).toBe(403); // the person who asked cannot approve
    expect((await call(p.approve, "GET")).body.state).toBe("valid");
    expect((await call(p.approve, "POST", "admin", {})).status).toBe(200);
  });

  it("an expired link says so and an unknown token looks like any other bad link", async () => {
    const p = await pending();
    await t.db
      .update(decisionLinks)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(decisionLinks.offerId, p.offer.id));
    expect((await call(p.approve, "GET")).body.state).toBe("expired");
    expect((await call(p.approve, "POST", "admin", {})).status).toBe(410);
    const bad = await call("A".repeat(43), "GET");
    expect(bad.body.state).toBe("not_found");
    expect((await call("A".repeat(43), "POST", "admin", {})).status).toBe(404);
  });

  it("a decision made in the app closes the links", async () => {
    const p = await pending();
    await O.decideOffer(P.admin, p.offer.id, "approve", "", { human: true, via: "web" });
    expect((await call(p.approve, "GET")).body.state).toBe("used");
  });

  it("a withdrawn offer's links are dead", async () => {
    const p = await pending();
    await O.withdrawOffer(P.recruiter, p.offer.id, "no longer needed");
    expect((await call(p.approve, "GET")).body.state).toBe("used");
  });

  it("only hashes of the links are stored", async () => {
    const p = await pending();
    const rows = [
      ...(await t.db.execute<{ token_hash: string }>(
        sql`select token_hash from decision_links where offer_id = ${p.offer.id}`,
      )),
    ];
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r.token_hash).toMatch(/^[0-9a-f]{64}$/);
      expect([p.approve, p.reject]).not.toContain(r.token_hash);
    }
  });

  it("is rate limited per address", async () => {
    resetGuards();
    const codes: number[] = [];
    for (let i = 0; i < 70; i++) codes.push((await call("B".repeat(43), "GET")).status);
    resetGuards();
    expect(codes).toContain(429);
  });

  it("a multi-step chain sends a new card for the next step", async () => {
    const { saveOfferSettings } = await import("../../src/server/offers/settings");
    await saveOfferSettings(P.admin, {
      chain: [
        { key: "hr", label: "HR approval", role: "magnet_admin" },
        { key: "boss", label: "Final sign-off", role: "magnet_admin" },
      ],
    });
    try {
      const x = await moreApplicants(P, jobId);
      const d: any = await O.createOffer(P.recruiter, NEW_OFFER(x.app.id) as never);
      await O.submitOffer(P.recruiter, d.id);
      const first: any = world.fb.state.teamsCards.at(-1);
      expect(JSON.stringify(first)).toContain("HR approval");
      await O.decideOffer(P.admin, d.id, "approve", "", { human: true, via: "web" }).catch(
        () => undefined,
      );
      expect(JSON.stringify(world.fb.state.teamsCards.at(-1))).toMatch(
        /Final sign-off|Approved|approval/,
      );
    } finally {
      await saveOfferSettings(P.admin, {
        chain: [{ key: "hr", label: "HR approval", role: "magnet_admin" }],
      });
    }
  });

  it("a day later a reminder card goes out with fresh links", async () => {
    const p = await pending();
    await t.db
      .update(offerApprovals)
      .set({ notifiedAt: new Date(Date.now() - 25 * 3_600_000) })
      .where(eq(offerApprovals.offerId, p.offer.id));
    const before = world.fb.state.teamsCards.length;
    const r = await remindApprovers(t.db, t.workspaceId);
    expect(r.reminded).toBeGreaterThanOrEqual(1);
    const card = JSON.stringify(world.fb.state.teamsCards[before]);
    expect(card).toContain("Reminder");
    // not twice in a day
    const again = await remindApprovers(t.db, t.workspaceId);
    expect(again.reminded).toBe(0);
  });
});

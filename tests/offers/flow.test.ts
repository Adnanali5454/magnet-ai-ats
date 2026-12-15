/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Pass mark: shortlist -> signed offer -> pending Employee in HRIS works end to end (on the stand-in), through the real doors:
 * REST for the recruiter, a Teams link for HR, the candidate portal, the signed webhook, the hand-off, and a human click for Hired.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { cookieFor } from "../helpers/as-user";
import { makeKeys, v1, web } from "../helpers/p4-http";
import { PEOPLE } from "../ats/_kit";
import {
  COMP,
  NEW_OFFER,
  applicantInOfferStage,
  enableTeams,
  futureDate,
  makeActors,
  standIn,
} from "./_kit";
import { PDF, useTempStorage } from "../verification/_kit";
import { handleDecideApi } from "../../src/server/api/p4-http";
import { handlePortalApi } from "../../src/server/api/portal-http";
import {
  CANDIDATE_COOKIE,
  createCandidateToken,
} from "../../src/server/security/candidate-session";
import { candidateContact } from "../../src/server/offers/common";
import { applications, offers } from "../../src/server/db/schema";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("offers");
let P: Record<string, Actor>;
let K: Record<string, string>;
let world: Awaited<ReturnType<typeof standIn>>;
const ORIGIN = "http://localhost:4100";

beforeAll(async () => {
  useTempStorage();
  P = (await makeActors(t)) as never;
  K = await makeKeys(t, P);
  world = await standIn(t);
  await enableTeams(t, `${world.fb.url}/__teams`);
});
afterAll(async () => world.close());

describe("shortlist to signed offer to pending Employee", () => {
  it("runs end to end with a verification gate, a Teams approval and a human click for Hired", async () => {
    const clock: Record<string, number> = {};
    const t0 = Date.now();
    const { app, cand, job } = await applicantInOfferStage(P, "End To End Role");
    const email = (await candidateContact(t.db, cand.id))!.email!;
    const portal = `${CANDIDATE_COOKIE}=${encodeURIComponent(createCandidateToken(email))}`;
    const portalCall = async (
      method: string,
      path: string,
      body?: unknown,
      raw?: Buffer,
      headers: Record<string, string> = {},
    ) => {
      const h: Record<string, string> = { cookie: portal, ...headers };
      if (method !== "GET") h.origin = ORIGIN;
      if (body !== undefined) h["content-type"] = "application/json";
      const r = await handlePortalApi(
        new Request(`${ORIGIN}/api/portal${path}`, {
          method,
          headers: h,
          body: raw ? new Uint8Array(raw) : body === undefined ? undefined : JSON.stringify(body),
        }),
      );
      return { status: r.status, body: (await r.json()) as any };
    };

    // 1. the job asks for verification: the candidate uploads documents in the portal, a person accepts them
    expect(
      (
        await v1(K.recruiter, "PUT", `/jobs/${job.id}/hiring-settings`, {
          verification_required: true,
        })
      ).status,
    ).toBe(200);
    await v1(K.recruiter, "POST", `/applications/${app.id}/documents/request`, {
      stage: "pre_offer",
    });
    for (const d of (await portalCall("GET", "/documents")).body.documents) {
      const up = await portalCall("POST", `/documents/${d.id}`, undefined, PDF(), {
        "x-file-name": `${d.item_key}.pdf`,
      });
      expect(up.status).toBe(200);
      expect(
        (await v1(K.recruiter, "POST", `/documents/${d.id}/review`, { decision: "accept" })).status,
      ).toBe(403); // an API key cannot accept a document
      expect(
        (await web("recruiter", "POST", `/documents/${d.id}/review`, { decision: "accept" }))
          .status,
      ).toBe(200);
    }
    expect(
      (await v1(K.recruiter, "GET", `/applications/${app.id}/verification-gate`)).body.data.ready,
    ).toBe(true);
    clock.verified = Date.now() - t0;

    // 2. the recruiter builds the offer and asks HR; Teams gets a card without pay
    const created = await v1(
      K.recruiter,
      "POST",
      "/offers",
      NEW_OFFER(app.id, { joining_date: futureDate(45) }),
    );
    expect(created.status).toBe(201);
    const id = created.body.data.id;
    const cardsBefore = world.fb.state.teamsCards.length;
    expect((await v1(K.recruiter, "POST", `/offers/${id}/submit`, {})).body.data.status).toBe(
      "pending_approval",
    );
    const card: any = world.fb.state.teamsCards[cardsBefore];
    const link = (title: string) =>
      card.attachments[0].content.actions.find((a: any) => a.title === title).url.split("/d/")[1];

    // 3. HR presses Approve in Teams, confirms on the page
    const cookie = await cookieFor(PEOPLE.admin.email, PEOPLE.admin.role);
    const dec = await handleDecideApi(
      new Request(`${ORIGIN}/api/decide/${link("Approve")}`, {
        method: "POST",
        headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ comment: "Within band" }),
      }),
      link("Approve"),
    );
    expect(dec.status).toBe(200);
    clock.approved = Date.now() - t0;

    // 4. a person sends it; HRIS now holds the applicant, the offer and the signature request
    expect((await v1(K.recruiter, "POST", `/offers/${id}/send`, {})).status).toBe(403); // an API key cannot
    const sent = await web("recruiter", "POST", `/offers/${id}/send`, {});
    expect(sent.status).toBe(200);
    expect(sent.body.data.status).toBe("sent");
    expect(world.fb.state.offers.size).toBeGreaterThanOrEqual(1);

    // 5. the candidate opens the offer in the portal and says yes
    const mine = (await portalCall("GET", "/offers")).body.offers[0];
    const detail = await portalCall("GET", `/offers/${mine.id}`);
    expect(detail.body.compensation.annual_ctc).toBe(COMP.annual_ctc);
    expect(
      (await portalCall("POST", `/offers/${mine.id}/respond`, { action: "accept" })).body
        .your_answer,
    ).toBe("accepted");

    // 6. the candidate signs in HRIS; the stage updates at once
    const tSign = Date.now();
    expect(await world.fb.signOffer(id, "signed")).toBe(200);
    const signed = (await t.db.select().from(offers).where(eq(offers.id, id)))[0];
    clock.signToStage = Date.now() - tSign;
    expect(signed.status).toBe("signed");
    expect(clock.signToStage).toBeLessThan(60_000);
    expect((await portalCall("GET", "/summary")).body.open_documents).toBeGreaterThan(0); // joining documents are now asked for

    // 7. the candidate sends the joining documents, a person accepts, then starts onboarding
    for (const d of (await portalCall("GET", "/documents")).body.documents.filter(
      (x: any) => x.status === "requested",
    )) {
      await portalCall("POST", `/documents/${d.id}`, undefined, PDF(), {
        "x-file-name": `${d.item_key}.pdf`,
      });
      await web("recruiter", "POST", `/documents/${d.id}/review`, { decision: "accept" });
    }
    expect((await v1(K.recruiter, "POST", `/offers/${id}/handoff`, {})).status).toBe(403);
    const hand = await web("recruiter", "POST", `/offers/${id}/handoff`, {});
    expect(hand.status).toBe(200);
    expect(hand.body.data.handoff.status).toBe("pending");
    expect(hand.body.data.hired).toBeUndefined(); // nobody asked for Hired
    expect(
      (await t.db.select().from(applications).where(eq(applications.id, app.id)))[0].status,
    ).toBe("active");

    // 8. HR approves the pending Employee in HRIS: the event comes back
    await world.fb.onboardingDecision(id, "approved");
    const done = (await v1(K.recruiter, "GET", `/offers/${id}`)).body.data;
    expect(done.handoff.status).toBe("approved");
    expect(done.hris.employee).toMatch(/^HR-EMP-/);

    // 9. only now a person clicks Hired
    const hired = await web("recruiter", "POST", `/offers/${id}/handoff`, { mark_hired: true });
    expect(hired.status).toBe(200);
    expect(hired.body.data.hired.done).toBe(true);
    expect(
      (await t.db.select().from(applications).where(eq(applications.id, app.id)))[0].status,
    ).toBe("hired");

    // one record each in HRIS for the whole journey
    expect([...world.fb.state.offers.values()].filter((o) => o.magnetOfferId === id)).toHaveLength(
      1,
    );
    expect(
      [...world.fb.state.onboardings.values()].filter(
        (o) => o.offer === world.fb.state.offers.get(id)!.id,
      ),
    ).toHaveLength(1);
    console.log(
      `[pass mark] end to end: verified ${clock.verified} ms, approved ${clock.approved} ms, sign to stage ${clock.signToStage} ms, total ${Date.now() - t0} ms`,
    );
  });
});

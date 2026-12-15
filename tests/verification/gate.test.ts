/* eslint-disable @typescript-eslint/no-explicit-any */
/** The verification gate before the final offer, plus REST and MCP for the verification resources. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeKeys, mcp, mcpTools, v1, web } from "../helpers/p4-http";
import {
  PDF,
  applicantInOfferStage,
  docsFor,
  makeActors,
  moreApplicants,
  standIn,
  NEW_OFFER,
  useTempStorage,
} from "./_kit";
import * as O from "../../src/server/offers/service";
import { setEnabled } from "../../src/server/connectors/instance";
import {
  setHiringSettings,
  getHiringSettings,
} from "../../src/server/verification/hiring-settings";
import { verificationGate } from "../../src/server/verification/gate";
import { reviewDocument, uploadDocument } from "../../src/server/verification/documents";
import {
  createEmployerVerification,
  cancelVerification,
  recordReply,
} from "../../src/server/verification/employer";
import {
  orderBackgroundCheck,
  refreshBackgroundCheck,
  reviewBackgroundCheck,
} from "../../src/server/verification/background";
import { recordConsent } from "../../src/server/verification/consent";
import { candidateDocuments, jobTeam, offers } from "../../src/server/db/schema";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("verification");
let P: Record<string, Actor>;
let K: Record<string, string>;
let world: Awaited<ReturnType<typeof standIn>>;
let jobId = "";
let plainJob = "";

beforeAll(async () => {
  useTempStorage();
  P = (await makeActors(t)) as never;
  K = await makeKeys(t, P);
  world = await standIn(t);
  jobId = (await applicantInOfferStage(P, "Gated Role")).job.id;
  plainJob = (await applicantInOfferStage(P, "Ungated Role")).job.id;
  await setHiringSettings(P.recruiter, jobId, { verification_required: true });
  await t.db
    .insert(jobTeam)
    .values({ workspaceId: t.workspaceId, jobId, userId: P.manager.userId!, role: "panel" });
  await setEnabled(t.db, t.workspaceId, "bgv_sandbox", true, { userId: null, label: "test" });
});
afterAll(async () => world.close());

async function gated(opts: { bg?: boolean } = {}) {
  if (opts.bg) await setHiringSettings(P.recruiter, jobId, { require_background_check: true });
  const x = await moreApplicants(P, jobId);
  const app = { id: x.app.id as string, candidateId: x.cand.id as string, jobId };
  return { ...app, x };
}
const approve = async (appId: string) => {
  const d: any = await O.createOffer(P.recruiter, NEW_OFFER(appId) as never);
  await O.submitOffer(P.recruiter, d.id);
  return (await O.decideOffer(P.admin, d.id, "approve", "", { human: true, via: "web" })) as any;
};
const acceptAllPreOffer = async (app: { id: string; candidateId: string; jobId: string }) => {
  const docs = await docsFor(t, app);
  for (const d of Object.values(docs).filter((x) => x.stage === "pre_offer")) {
    await uploadDocument(t.db, t.workspaceId, app.candidateId, d.id, {
      name: "f.pdf",
      bytes: PDF(),
    });
    await reviewDocument(P.recruiter, d.id, "accept", undefined, { human: true });
  }
};

describe("the gate", () => {
  it("is not required unless the job asks", async () => {
    const x = await moreApplicants(P, plainJob);
    expect(await verificationGate(t.db, x.app.id, plainJob)).toEqual({
      required: false,
      ready: true,
      blockers: [],
    });
    const a = await approve(x.app.id);
    expect(((await O.sendOffer(P.recruiter, a.id, { human: true })) as any).status).toBe("sent");
  });

  it("with nothing requested, the gate says documents are missing", async () => {
    const g = await gated();
    const gate = await verificationGate(t.db, g.id, jobId);
    expect(gate.required).toBe(true);
    expect(gate.ready).toBe(false);
    expect(gate.blockers[0]).toMatch(/No documents have been requested/);
  });

  it("required documents must be accepted, not just uploaded", async () => {
    const g = await gated();
    const docs = await docsFor(t, g);
    let gate = await verificationGate(t.db, g.id, jobId);
    expect(gate.blockers.join(" ")).toContain("Photo ID");
    await uploadDocument(t.db, t.workspaceId, g.candidateId, docs.id_proof.id, {
      name: "id.pdf",
      bytes: PDF(),
    });
    gate = await verificationGate(t.db, g.id, jobId);
    expect(gate.blockers.join(" ")).toMatch(/Photo ID.*uploaded/);
    await acceptAllPreOffer(g);
    gate = await verificationGate(t.db, g.id, jobId);
    expect(gate).toMatchObject({ ready: true, blockers: [] });
    // pre-joining items do not hold the offer back
    const rows = await t.db
      .select()
      .from(candidateDocuments)
      .where(eq(candidateDocuments.applicationId, g.id));
    expect(rows.some((r) => r.stage === "pre_joining" && r.status === "requested")).toBe(true);
  });

  it("an open employer question blocks until it is answered or closed", async () => {
    const g = await gated();
    await acceptAllPreOffer(g);
    await recordConsent(t.db, t.workspaceId, g.candidateId, "verification", "portal");
    const v: any = await createEmployerVerification(P.recruiter, g.id, {
      employer_name: "Past Co",
      contact_email: "hr@past.example.test",
      claim: {},
    });
    expect((await verificationGate(t.db, g.id, jobId)).blockers).toContain(
      "Waiting for the reply from Past Co",
    );
    await recordReply(P.recruiter, v.id, { confirms: "yes" }, "email", { human: true });
    expect((await verificationGate(t.db, g.id, jobId)).ready).toBe(true);
    const v2: any = await createEmployerVerification(P.recruiter, g.id, {
      employer_name: "Other Co",
      contact_email: "hr@other.example.test",
      claim: {},
    });
    expect((await verificationGate(t.db, g.id, jobId)).ready).toBe(false);
    await cancelVerification(P.recruiter, v2.id);
    expect((await verificationGate(t.db, g.id, jobId)).ready).toBe(true);
  });

  it("when the job requires a background check it must be ordered, finished and read", async () => {
    const g = await gated({ bg: true });
    await acceptAllPreOffer(g);
    expect((await verificationGate(t.db, g.id, jobId)).blockers.join(" ")).toMatch(
      /has not been ordered/,
    );
    await recordConsent(t.db, t.workspaceId, g.candidateId, "background_check", "portal");
    const o: any = await orderBackgroundCheck(P.recruiter, g.id, {});
    expect((await verificationGate(t.db, g.id, jobId)).blockers.join(" ")).toMatch(/not finished/);
    await refreshBackgroundCheck(P.recruiter, o.id);
    expect((await verificationGate(t.db, g.id, jobId)).ready).toBe(true); // clear
    await setHiringSettings(P.recruiter, jobId, { require_background_check: false });
  });

  it("a result that needs a look holds the gate until a person records a decision; a concern keeps it closed", async () => {
    await setHiringSettings(P.recruiter, jobId, { require_background_check: true });
    const x = await moreApplicants(P, jobId, "Rev Person");
    const { newCandidate } = await import("../ats/_kit");
    void x;
    const c = await newCandidate(P.recruiter, {
      fullName: "Rev Check",
      email: `rev${Math.random().toString(36).slice(2, 7)}+review@example.test`,
    });
    const { addApplication, moveApplication } = await import("../../src/server/ats/applications");
    const { getJob } = await import("../../src/server/ats/jobs");
    const app = await addApplication(P.recruiter, { candidateId: c.id, jobId });
    await moveApplication(
      P.recruiter,
      app.id,
      (await getJob(P.recruiter, jobId)).stages.find((s: any) => s.kind === "offer")!.id,
    );
    const g = { id: app.id, candidateId: c.id, jobId };
    await acceptAllPreOffer(g);
    await recordConsent(t.db, t.workspaceId, c.id, "background_check", "portal");
    const o: any = await orderBackgroundCheck(P.recruiter, g.id, {});
    await refreshBackgroundCheck(P.recruiter, o.id);
    expect((await verificationGate(t.db, g.id, jobId)).blockers.join(" ")).toMatch(
      /person must read/,
    );
    await reviewBackgroundCheck(P.recruiter, o.id, "concern", "Looks wrong, asking the candidate", {
      human: true,
    });
    expect((await verificationGate(t.db, g.id, jobId)).ready).toBe(false);
    await reviewBackgroundCheck(P.recruiter, o.id, "cleared", "Candidate explained, fine", {
      human: true,
    });
    expect((await verificationGate(t.db, g.id, jobId)).ready).toBe(true);
    await setHiringSettings(P.recruiter, jobId, { require_background_check: false });
  });
});

describe("the gate holds back the final offer", () => {
  it("send is refused with the reasons, and dry run lists them", async () => {
    const g = await gated();
    const a = await approve(g.id);
    const dry: any = await O.sendOffer(P.recruiter, a.id, { human: true, dryRun: true });
    expect(dry.ok).toBe(false);
    expect(dry.blockers.length).toBeGreaterThan(0);
    const e: any = await O.sendOffer(P.recruiter, a.id, { human: true }).catch((x) => x);
    expect(e.status).toBe(409);
    expect(e.message).toMatch(/Verification is not finished/);
    expect(e.details.blockers.length).toBeGreaterThan(0);
    expect((await t.db.select().from(offers).where(eq(offers.id, a.id)))[0].status).toBe(
      "approved",
    );
  });

  it("once verified, it goes", async () => {
    const g = await gated();
    const a = await approve(g.id);
    await acceptAllPreOffer(g);
    expect(((await O.sendOffer(P.recruiter, a.id, { human: true })) as any).status).toBe("sent");
  });

  it("only a Magnet Admin overrides, with a reason, and it is recorded", async () => {
    const g = await gated();
    const a = await approve(g.id);
    await expect(
      O.sendOffer(P.recruiter, a.id, { human: true, overrideVerification: "urgent" }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      O.sendOffer(P.admin, a.id, { human: true, overrideVerification: "  " }),
    ).rejects.toMatchObject({ status: 409 });
    const s: any = await O.sendOffer(P.admin, a.id, {
      human: true,
      overrideVerification: "CEO asked, documents follow",
    });
    expect(s.status).toBe("sent");
    expect(s.verification_override).toBe("CEO asked, documents follow");
    expect(s.events.some((e: any) => e.type === "sent" && e.data.verification_override)).toBe(true);
  });
});

describe("hiring settings, REST and MCP", () => {
  it("settings are per job; Recruiter and Admin change them, a Hiring Manager of the job only reads", async () => {
    expect((await getHiringSettings(P.manager, jobId)).verification_required).toBe(true);
    await expect(
      setHiringSettings(P.manager, jobId, { verification_required: false }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      setHiringSettings(P.interviewer, jobId, { verification_required: false }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(getHiringSettings(P.manager, plainJob)).rejects.toMatchObject({ status: 404 });
    const d: any = await setHiringSettings(
      P.recruiter,
      plainJob,
      { referral_bonus_label: "Standard" },
      { dryRun: true },
    );
    expect(d.dry_run).toBe(true);
    expect((await getHiringSettings(P.recruiter, plainJob)).referral_bonus_label).toBeNull();
  });

  it("REST: gate, checklists, documents, hiring settings", async () => {
    const g = await gated();
    const gate = await v1(K.recruiter, "GET", `/applications/${g.id}/verification-gate`);
    expect(gate.body.data.required).toBe(true);
    expect((await v1(K.interviewer, "GET", `/applications/${g.id}/verification-gate`)).status).toBe(
      403,
    );
    const req = await v1(K.recruiter, "POST", `/applications/${g.id}/documents/request`, {
      stage: "pre_offer",
    });
    expect(req.body.data.created).toBeGreaterThan(0);
    const list = await v1(K.recruiter, "GET", `/applications/${g.id}/documents`);
    expect(list.body.data.documents.length).toBe(req.body.data.created);
    expect(
      (
        await v1(K.recruiter, "PUT", `/jobs/${jobId}/hiring-settings`, {
          verification_required: true,
          dry_run: true,
        })
      ).body.data.dry_run,
    ).toBe(true);
    expect(
      (
        await v1(K.admin, "POST", "/checklists", {
          name: "Contractors",
          employment_types: ["contract"],
          items: [{ key: "gst", label: "GST certificate" }],
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await v1(K.coordinator, "POST", "/checklists", {
          name: "Nope",
          items: [{ key: "gst", label: "GST certificate" }],
        })
      ).status,
    ).toBe(403);
  });

  it("REST: consent can be recorded by a person with a note, and unlocks employer emails", async () => {
    const g = await gated();
    const body = { employer_name: "Rest Co", contact_email: "hr@rest.example.test" };
    expect(
      (await v1(K.recruiter, "POST", `/applications/${g.id}/employer-verifications`, body)).status,
    ).toBe(409);
    const consentBody = { purpose: "verification", note: "Agreed by email on 12 Oct" };
    expect(
      (await v1(K.recruiter, "POST", `/applications/${g.id}/verification-consent`, consentBody))
        .status,
    ).toBe(403); // an API key cannot speak for the candidate
    const c = await web(
      "recruiter",
      "POST",
      `/applications/${g.id}/verification-consent`,
      consentBody,
    );
    expect(c.status).toBe(200);
    expect(
      (await v1(K.recruiter, "POST", `/applications/${g.id}/employer-verifications`, body)).status,
    ).toBe(201);
  });

  it("REST: the background check review is web only", async () => {
    const g = await gated();
    await recordConsent(t.db, t.workspaceId, g.candidateId, "background_check", "portal");
    const o = (
      await v1(K.recruiter, "POST", `/applications/${g.id}/background-checks`, { package: "basic" })
    ).body.data;
    await v1(K.recruiter, "POST", `/background-checks/${o.id}/refresh`, {});
    expect(
      (
        await v1(K.recruiter, "POST", `/background-checks/${o.id}/review`, {
          decision: "cleared",
          note: "x",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await web("recruiter", "POST", `/background-checks/${o.id}/review`, {
          decision: "cleared",
          note: "all fine",
        })
      ).status,
    ).toBe(200);
  });

  it("MCP: verification tools default to dry run and offer no review tool", async () => {
    const names = await mcpTools(K.recruiter);
    for (const n of [
      "verification_gate",
      "documents_request",
      "documents_review",
      "employer_verification_create",
      "background_check_order",
      "hiring_settings_set",
      "portal_message_send",
    ])
      expect(names, n).toContain(n);
    expect(names).not.toContain("background_check_review");
    const g = await gated();
    const dry = await mcp(K.recruiter, "documents_request", { application_id: g.id });
    expect(dry.data.dry_run).toBe(true);
    expect(
      await t.db
        .select()
        .from(candidateDocuments)
        .where(eq(candidateDocuments.applicationId, g.id)),
    ).toHaveLength(0);
    const real = await mcp(K.recruiter, "documents_request", {
      application_id: g.id,
      dry_run: false,
    });
    expect(real.data.created).toBeGreaterThan(0);
    expect(
      (await mcp(K.recruiter, "verification_gate", { application_id: g.id })).data.required,
    ).toBe(true);
    expect((await mcp(K.interviewer, "verification_gate", { application_id: g.id })).isError).toBe(
      true,
    );
    const msg = await mcp(K.recruiter, "portal_message_send", {
      application_id: g.id,
      body: "Please upload your ID",
    });
    expect(msg.data.dry_run).toBe(true);
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Phase 4 review fixes for verification: consent re-checks, failed sends, fail-closed scan, background check states, web-only evidence. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeKeys, mcp, v1, web } from "../helpers/p4-http";
import {
  PDF,
  applicantInOfferStage,
  docsFor,
  makeActors,
  moreApplicants,
  useTempStorage,
} from "./_kit";
import {
  backgroundChecks,
  candidateDocuments,
  verificationRequests,
} from "../../src/server/db/schema";
import { FakeVirusScanner, setVirusScanner } from "../../src/server/intake/virus";
import { getStorage } from "../../src/server/intake/storage";
import { setEnabled } from "../../src/server/connectors/instance";
import {
  chaseVerifications,
  createEmployerVerification,
  recordReply,
  remindVerification,
  sendDraftVerification,
} from "../../src/server/verification/employer";
import { applyVendorStatus, orderBackgroundCheck } from "../../src/server/verification/background";
import { recordConsent, withdrawConsent } from "../../src/server/verification/consent";
import { onConsentWithdrawn } from "../../src/server/verification/withdraw";
import {
  missingForJoining,
  acceptedDocuments,
  rescanDocuments,
  reviewDocument,
  uploadDocument,
} from "../../src/server/verification/documents";
import { setHiringSettings } from "../../src/server/verification/hiring-settings";
import { verificationGate } from "../../src/server/verification/gate";
import {
  registerCandidateMessageProvider,
  sentCandidateMessages,
} from "../../src/server/messaging/candidate-message";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("verification");
let P: Record<string, Actor>;
let K: Record<string, string>;
let jobId = "";

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  K = await makeKeys(t, P);
  useTempStorage();
  await setEnabled(t.db, t.workspaceId, "bgv_sandbox", true, { userId: null, label: "test" });
  jobId = (await applicantInOfferStage(P, "Review Fix Verification")).job.id;
});
afterAll(() => {
  delete process.env.CANDIDATE_MESSAGE_PROVIDER;
  setVirusScanner(undefined);
});

const target = async (consent: "verification" | "background_check" | null = "verification") => {
  const x = await moreApplicants(P, jobId, "Fix Person");
  if (consent) await recordConsent(t.db, t.workspaceId, x.cand.id, consent, "portal");
  return { appId: x.app.id as string, candidateId: x.cand.id as string, jobId };
};
const input = (over: Record<string, unknown> = {}) => ({
  employer_name: `Past Co ${Math.random().toString(36).slice(2, 7)}`,
  contact_email: "hr@past.example.test",
  claim: {},
  ...over,
});
const vrow = async (id: string) =>
  (await t.db.select().from(verificationRequests).where(eq(verificationRequests.id, id)))[0];

describe("consent is checked when the email leaves (finding 4)", () => {
  it("a draft cannot be sent after the candidate withdrew; the request is cancelled and nothing goes out", async () => {
    const x = await target();
    const d: any = await createEmployerVerification(P.recruiter, x.appId, input({ send: false }));
    await withdrawConsent(t.db, x.candidateId, "verification");
    const n = sentCandidateMessages.length;
    await expect(sendDraftVerification(P.recruiter, d.id)).rejects.toMatchObject({ status: 409 });
    expect(sentCandidateMessages.length).toBe(n);
    const r = await vrow(d.id);
    expect(r.status).toBe("cancelled");
    expect(r.tokenHash).toBeNull();
  });

  it("a reminder, by hand or by the timer, is not sent after the candidate withdrew", async () => {
    const x = await target();
    const v: any = await createEmployerVerification(P.recruiter, x.appId, input());
    const y = await target();
    const w: any = await createEmployerVerification(P.recruiter, y.appId, input());
    await withdrawConsent(t.db, x.candidateId, "verification");
    await withdrawConsent(t.db, y.candidateId, "verification");
    const n = sentCandidateMessages.length;
    await expect(remindVerification(P.recruiter, v.id)).rejects.toMatchObject({ status: 409 });
    const out = await chaseVerifications(
      t.db,
      t.workspaceId,
      new Date(Date.now() + 4 * 86_400_000),
    );
    expect(out.reminded).toBe(0);
    expect(sentCandidateMessages.length).toBe(n);
    expect((await vrow(v.id)).status).toBe("cancelled");
    expect((await vrow(w.id)).status).toBe("cancelled");
  });

  it("withdrawing in the portal cancels the open requests and running background checks at once", async () => {
    const x = await target();
    const v: any = await createEmployerVerification(P.recruiter, x.appId, input());
    const d: any = await createEmployerVerification(P.recruiter, x.appId, input({ send: false }));
    await withdrawConsent(t.db, x.candidateId, "verification");
    const out = await onConsentWithdrawn(t.db, t.workspaceId, x.candidateId, "verification");
    expect(out.employer_checks_cancelled).toBe(2);
    expect((await vrow(v.id)).status).toBe("cancelled");
    expect((await vrow(d.id)).status).toBe("cancelled");

    const y = await target("background_check");
    const o: any = await orderBackgroundCheck(P.recruiter, y.appId, { package: "basic" });
    expect(["requested", "in_progress"]).toContain(o.status);
    await withdrawConsent(t.db, y.candidateId, "background_check");
    const out2 = await onConsentWithdrawn(t.db, t.workspaceId, y.candidateId, "background_check");
    expect(out2.background_checks_cancelled).toBe(1);
    expect(
      (await t.db.select().from(backgroundChecks).where(eq(backgroundChecks.id, o.id)))[0].status,
    ).toBe("cancelled");
  });
});

describe("an email that was not sent is a failure (finding 5)", () => {
  it("the first email, a draft and a reminder all report it and keep the old state", async () => {
    registerCandidateMessageProvider({
      id: "nosend",
      channels: ["whatsapp"], // cannot carry email: sent=false
      async send() {},
    });
    const x = await target();
    const ok: any = await createEmployerVerification(P.recruiter, x.appId, input());
    process.env.CANDIDATE_MESSAGE_PROVIDER = "nosend";
    // reminder: the old link and the count stay
    const before = await vrow(ok.id);
    await expect(remindVerification(P.recruiter, ok.id)).rejects.toMatchObject({ status: 409 });
    const after = await vrow(ok.id);
    expect(after.tokenHash).toBe(before.tokenHash);
    expect(after.reminders).toBe(before.reminders);
    // first email: saved as a draft
    const y = await target();
    await expect(createEmployerVerification(P.recruiter, y.appId, input())).rejects.toMatchObject({
      status: 409,
    });
    const [saved] = await t.db
      .select()
      .from(verificationRequests)
      .where(eq(verificationRequests.applicationId, y.appId));
    expect(saved.status).toBe("draft");
    expect(saved.tokenHash).toBeNull();
    // draft send: goes back to draft
    await expect(sendDraftVerification(P.recruiter, saved.id)).rejects.toMatchObject({
      status: 409,
    });
    const again = await vrow(saved.id);
    expect(again.status).toBe("draft");
    expect(again.tokenHash).toBeNull();
    delete process.env.CANDIDATE_MESSAGE_PROVIDER;
    expect(((await sendDraftVerification(P.recruiter, saved.id)) as any).status).toBe("sent");
  });
});

describe("the virus scan fails closed (finding 6)", () => {
  const upload = async (scanner: FakeVirusScanner | undefined) => {
    setVirusScanner(scanner);
    const x = await target(null);
    const docs = await docsFor(t, { id: x.appId, candidateId: x.candidateId, jobId });
    await uploadDocument(t.db, t.workspaceId, x.candidateId, docs.pan.id, {
      name: "pan.pdf",
      bytes: PDF(),
    });
    return { x, docId: docs.pan.id };
  };

  it("a file that was skipped or errored cannot be accepted, and is not handed off", async () => {
    for (const scanner of [
      undefined,
      new FakeVirusScanner(() => ({ status: "error", detail: "unreachable" })),
    ]) {
      const { x, docId } = await upload(scanner);
      await expect(
        reviewDocument(P.recruiter, docId, "accept", undefined, { human: true }),
      ).rejects.toMatchObject({
        status: 409,
        message: expect.stringMatching(/not been virus scanned/),
      });
      // even a document that got accepted some other way is not handed off or counted as ready
      await t.db
        .update(candidateDocuments)
        .set({ status: "accepted", stage: "pre_joining" })
        .where(eq(candidateDocuments.id, docId));
      expect(await acceptedDocuments(t.db, x.appId)).toHaveLength(0);
      expect((await missingForJoining(t.db, x.appId)).join(" ")).toMatch(/not virus scanned yet/);
    }
  });

  it("the rescan timer turns skipped into clean (then a person can accept) and removes an infected file", async () => {
    const { docId } = await upload(undefined);
    const fake = new FakeVirusScanner();
    setVirusScanner(fake);
    const out = await rescanDocuments(t.db, t.workspaceId);
    expect(out.clean).toBeGreaterThanOrEqual(1);
    const [row] = await t.db
      .select()
      .from(candidateDocuments)
      .where(eq(candidateDocuments.id, docId));
    expect(row.scanStatus).toBe("clean");
    const ok: any = await reviewDocument(P.recruiter, docId, "accept", undefined, { human: true });
    expect(ok.status).toBe("accepted");

    // a file that turns out infected on the second look
    const bad = await upload(undefined);
    const [r2] = await t.db
      .select()
      .from(candidateDocuments)
      .where(eq(candidateDocuments.id, bad.docId));
    await getStorage().put(
      r2.storageKey!,
      PDF("EICAR-STANDARD-ANTIVIRUS-TEST-FILE"),
      "application/pdf",
    );
    setVirusScanner(new FakeVirusScanner());
    const out2 = await rescanDocuments(t.db, t.workspaceId);
    expect(out2.infected).toBe(1);
    const [r3] = await t.db
      .select()
      .from(candidateDocuments)
      .where(eq(candidateDocuments.id, bad.docId));
    expect(r3).toMatchObject({ scanStatus: "infected", status: "rejected", storageKey: null });
  });

  it("the verification gate also holds an accepted but never scanned document", async () => {
    const x = await target(null);
    const j = (await applicantInOfferStage(P, "Gate Scan Role")).job;
    await setHiringSettings(P.admin, j.id, { verification_required: true });
    const docs = await docsFor(t, { id: x.appId, candidateId: x.candidateId, jobId });
    await t.db
      .update(candidateDocuments)
      .set({ status: "accepted", scanStatus: "skipped" })
      .where(eq(candidateDocuments.applicationId, x.appId));
    void docs;
    const gate = await verificationGate(t.db, x.appId, j.id);
    expect(gate.blockers.join(" ")).toMatch(/not virus scanned yet/);
  });
});

describe("background check states only move forward (finding 7)", () => {
  const makeCheck = async (over: Partial<typeof backgroundChecks.$inferInsert> = {}) => {
    const x = await target(null);
    const [b] = await t.db
      .insert(backgroundChecks)
      .values({
        workspaceId: t.workspaceId,
        applicationId: x.appId,
        candidateId: x.candidateId,
        vendor: "sandbox",
        vendorRef: `ref-${Math.random().toString(36).slice(2)}`,
        status: "complete",
        result: "review",
        reviewedBy: P.recruiter.userId,
        reviewedAt: new Date(),
        reviewNote: "Looked fine",
        ...over,
      })
      .returning();
    return { b, ...x };
  };

  it("a changed result clears the review and closes the gate again", async () => {
    const { b, appId } = await makeCheck();
    const j = (await applicantInOfferStage(P, "Gate Bgv Role")).job;
    await setHiringSettings(P.admin, j.id, { verification_required: true });
    const text = /A person must read the background check result/;
    // the earlier reading stands while nothing changes
    expect((await verificationGate(t.db, appId, j.id)).blockers.join(" ")).not.toMatch(text);
    const same = await applyVendorStatus(
      t.db,
      t.workspaceId,
      b,
      { status: "complete", result: "review" },
      "vendor",
    );
    expect(same.reviewedBy).toBe(P.recruiter.userId);
    const upd = await applyVendorStatus(
      t.db,
      t.workspaceId,
      b,
      { status: "complete", result: "adverse" },
      "vendor",
    );
    expect(upd).toMatchObject({
      result: "adverse",
      reviewedBy: null,
      reviewedAt: null,
      reviewNote: null,
    });
    expect((await verificationGate(t.db, appId, j.id)).blockers.join(" ")).toMatch(text);
  });

  it("changed lines alone also reopen the review", async () => {
    const { b } = await makeCheck({ summary: [{ check: "identity", status: "clear", note: "" }] });
    const upd = await applyVendorStatus(
      t.db,
      t.workspaceId,
      b,
      { status: "complete", lines: [{ check: "identity", status: "adverse", note: "mismatch" }] },
      "vendor",
    );
    expect(upd.reviewedBy).toBeNull();
    expect(upd.result).toBe("review"); // the result is kept when the vendor sends none
  });

  it("a late or replayed older state is ignored; failed and cancelled stay final", async () => {
    const { b } = await makeCheck({ reviewedBy: null, reviewedAt: null, reviewNote: null });
    const back = await applyVendorStatus(
      t.db,
      t.workspaceId,
      b,
      { status: "in_progress" },
      "vendor",
    );
    expect(back.status).toBe("complete");
    const failed = await makeCheck({ status: "failed", result: null });
    expect(
      (
        await applyVendorStatus(
          t.db,
          t.workspaceId,
          failed.b,
          { status: "complete", result: "clear" },
          "vendor",
        )
      ).status,
    ).toBe("failed");
    const gone = await makeCheck({ status: "cancelled", result: null });
    expect(
      (
        await applyVendorStatus(
          t.db,
          t.workspaceId,
          gone.b,
          { status: "complete", result: "clear" },
          "vendor",
        )
      ).status,
    ).toBe("cancelled");
  });

  it("moving forward from in progress to complete still works", async () => {
    const { b } = await makeCheck({
      status: "in_progress",
      result: null,
      reviewedBy: null,
      reviewedAt: null,
    });
    const upd = await applyVendorStatus(
      t.db,
      t.workspaceId,
      b,
      { status: "complete", result: "clear" },
      "vendor",
    );
    expect(upd).toMatchObject({ status: "complete", result: "clear" });
  });
});

describe("evidence needs a person in the web app (finding 8)", () => {
  it("recording an employer answer: service, REST key and MCP refuse; the web app works", async () => {
    const x = await target();
    const v: any = await createEmployerVerification(P.recruiter, x.appId, input());
    await expect(
      recordReply(P.recruiter, v.id, { confirms: "yes" }, "phone"),
    ).rejects.toMatchObject({
      status: 403,
    });
    const dry: any = await recordReply(P.recruiter, v.id, { confirms: "yes" }, "phone", {
      dryRun: true,
    });
    expect(dry.requires_web_session).toBe(true);
    const body = { via: "phone", confirms: "yes" };
    expect(
      (await v1(K.recruiter, "POST", `/employer-verifications/${v.id}/reply`, body)).status,
    ).toBe(403);
    const m: any = await mcp(K.recruiter, "employer_verification_record_reply", {
      verification_id: v.id,
      via: "phone",
      confirms: "yes",
      dry_run: false,
    });
    expect(m.isError).toBe(true);
    expect((await vrow(v.id)).status).toBe("sent");
    const w = await web("recruiter", "POST", `/employer-verifications/${v.id}/reply`, body);
    expect(w.status).toBe(200);
    expect((await vrow(v.id)).status).toBe("replied");
  });

  it("accepting a document: a key and MCP get 403 and may still send one back; the web app accepts", async () => {
    setVirusScanner(new FakeVirusScanner());
    const x = await target(null);
    const docs = await docsFor(t, { id: x.appId, candidateId: x.candidateId, jobId });
    await uploadDocument(t.db, t.workspaceId, x.candidateId, docs.pan.id, {
      name: "p.pdf",
      bytes: PDF(),
    });
    await uploadDocument(t.db, t.workspaceId, x.candidateId, docs.id_proof.id, {
      name: "i.pdf",
      bytes: PDF(),
    });
    expect(
      (await v1(K.recruiter, "POST", `/documents/${docs.pan.id}/review`, { decision: "accept" }))
        .status,
    ).toBe(403);
    const m: any = await mcp(K.recruiter, "documents_review", {
      document_id: docs.pan.id,
      decision: "accept",
      dry_run: false,
    });
    expect(m.isError).toBe(true);
    const back = await v1(K.recruiter, "POST", `/documents/${docs.id_proof.id}/review`, {
      decision: "reject",
      note: "Photo is blurry",
    });
    expect(back.status).toBe(200);
    expect(
      (await web("recruiter", "POST", `/documents/${docs.pan.id}/review`, { decision: "accept" }))
        .status,
    ).toBe(200);
  });

  it("ordering a background check on staff say-so needs the web app; the candidate's own tick does not", async () => {
    const x = await target(null);
    await expect(
      orderBackgroundCheck(P.recruiter, x.appId, { consent_recorded_by_staff: true }),
    ).rejects.toMatchObject({ status: 403 });
    const dry: any = await orderBackgroundCheck(
      P.recruiter,
      x.appId,
      { consent_recorded_by_staff: true },
      { dryRun: true },
    );
    expect(dry.requires_web_session).toBe(true);
    const k = await v1(K.recruiter, "POST", `/applications/${x.appId}/background-checks`, {
      package: "basic",
      consent_recorded_by_staff: true,
    });
    expect(k.status).toBe(403);
    const m: any = await mcp(K.recruiter, "background_check_order", {
      application_id: x.appId,
      consent_recorded_by_staff: true,
      dry_run: false,
    });
    expect(m.isError).toBe(true);
    const w = await web("recruiter", "POST", `/applications/${x.appId}/background-checks`, {
      package: "basic",
      consent_recorded_by_staff: true,
    });
    expect(w.status).toBe(201);
    // with the candidate's own tick an API key may order
    const y = await target("background_check");
    expect(
      (
        await v1(K.recruiter, "POST", `/applications/${y.appId}/background-checks`, {
          package: "basic",
        })
      ).status,
    ).toBe(201);
  });
});

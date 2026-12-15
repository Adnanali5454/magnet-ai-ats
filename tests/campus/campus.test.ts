/* eslint-disable @typescript-eslint/no-explicit-any */
/** Campus hiring: the directory, the TPO portal and who can see what, registration rules, the queue, scheduling, offers, messages. */
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import {
  applications,
  campusBatches,
  campusStudents,
  commsBulkSends,
  commsMessages,
  offers,
  tpoLinks,
} from "../../src/server/db/schema";
import * as Col from "../../src/server/campus/colleges";
import * as D from "../../src/server/campus/drive";
import * as S from "../../src/server/campus/students";
import * as T from "../../src/server/campus/tpo";
import * as B from "../../src/server/campus/bulk";
import * as R from "../../src/server/campus/results";
import * as M from "../../src/server/campus/microsite";
import * as L from "../../src/server/campus/dashboard";
import { registerPublic, publicDriveInfo } from "../../src/server/campus/register";
import { publicCheckin } from "../../src/server/interviews/drives";
import { resetGuards } from "../../src/server/careers/guards";
import { createTemplate, submitTemplate, approveTemplate } from "../../src/server/comms/templates";
import { recordOptOut } from "../../src/server/comms/consent";
import { useProviders } from "../comms/_kit";
import { college, iso, makeActors, setupDrive, takeTest, useCollectingQueue } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("campus_main");
let P: Record<string, Actor>;
let A: Awaited<ReturnType<typeof college>>;
let B2: Awaited<ReturnType<typeof college>>;
let ctx: Awaited<ReturnType<typeof setupDrive>>;
let ctxB: Awaited<ReturnType<typeof setupDrive>>;

const student = (i: number, domain = "a") => ({
  name: `Pupil ${i} Example`,
  email: `pupil${i}@${domain}.example.test`,
  phone: `9${String(700000000 + i).slice(0, 9)}`,
  roll_no: `R${i}`,
  branch: "CSE",
  consent: true as const,
});

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  resetGuards();
  process.env.CAMPUS_REGISTER_PER_IP = "100000";
  process.env.CAMPUS_REGISTER_PER_EMAIL = "100";
  A = await college(P.admin, "Alpha Institute", "tpo@alpha.example.test");
  B2 = await college(P.admin, "Beta College", "tpo@beta.example.test");
  ctx = await setupDrive(t, P.admin, A.college.id);
  ctxB = await setupDrive(t, P.admin, B2.college.id, { name: "Beta Drive" });
});

describe("the directory", () => {
  it("keeps one row per college and masks contact details without the contact privilege", async () => {
    await expect(
      Col.createCollege(P.admin, { name: "alpha  institute", city: "Pune" } as any),
    ).rejects.toMatchObject({ status: 409 });
    const upd: any = await Col.updateCollege(P.recruiter, A.college.id, {
      tier: "tier1",
      mou_status: "signed",
      mou_until: "2027-03-31",
    });
    expect(upd.tier).toBe("tier1");
    const asAdmin: any = await Col.getCollege(P.admin, A.college.id);
    expect(asAdmin.contacts[0].email).toBe("tpo@alpha.example.test");
    const asViewer: any = await Col.getCollege(P.viewer, A.college.id);
    expect(asViewer.contacts[0].email).toMatch(/\*\*\*/);
    expect(asViewer.contacts[0].phone).toBeNull();
    await expect(Col.createCollege(P.viewer, { name: "Gamma" } as any)).rejects.toMatchObject({
      status: 403,
    });
    await expect(Col.listColleges(P.interviewer)).rejects.toMatchObject({ status: 403 });
    await expect(Col.listColleges(P.agency)).rejects.toMatchObject({ status: 403 });
  });
  it("shows past drives and results of a college", async () => {
    const c: any = await Col.getCollege(P.recruiter, A.college.id);
    expect(c.drives.some((d: any) => d.id === ctx.drive.id)).toBe(true);
  });
});

describe("registration rules", () => {
  it("is not available for a draft, a closed or an unpublished drive; the same answer for a repeat", async () => {
    const draft: any = await D.createCampusDrive(P.admin, {
      college_id: A.college.id,
      name: "Draft Drive",
    } as any);
    await expect(registerPublic(t.db, draft.slug, student(1), "1.1.1.1")).rejects.toMatchObject({
      status: 404,
    });
    const first: any = await registerPublic(t.db, ctx.drive.slug, student(1), "1.1.1.1");
    const again: any = await registerPublic(t.db, ctx.drive.slug, student(1), "1.1.1.1");
    expect(again).toEqual(first);
    const info: any = await publicDriveInfo(t.db, ctx.drive.slug);
    expect(JSON.stringify(info)).not.toMatch(/@/);
    expect(info.registration.state).toBe("open");
    await expect(
      registerPublic(t.db, ctx.drive.slug, { ...student(2), consent: false }, "1.1.1.1"),
    ).rejects.toMatchObject({ status: 422 });
  });

  it("reuses a person already in Magnet: no second candidate, no second application", async () => {
    const before = await t.db.execute<any>(sql`select count(*)::int n from candidates`);
    await registerPublic(t.db, ctx.drive.slug, student(1), "1.1.1.1");
    const after = await t.db.execute<any>(sql`select count(*)::int n from candidates`);
    expect(after[0].n).toBe(before[0].n);
    // the same person on a second drive of the same job reuses candidate and application
    const second: any = await D.createCampusDrive(P.admin, {
      college_id: A.college.id,
      job_id: ctx.job.id,
      name: "Second Drive",
    } as any);
    await M.publishMicrosite(P.admin, second.id, true);
    await D.setCampusDriveStatus(P.admin, second.id, "registration_open");
    await registerPublic(t.db, second.slug, student(1), "1.1.1.1");
    const [n] = await t.db.execute<any>(
      sql`select count(*)::int n from applications where job_id = ${ctx.job.id}`,
    );
    expect(n.n).toBe(1);
  });

  it("a full drive puts newcomers on the waiting list, and late students are let in only on purpose", async () => {
    await D.updateCampusDrive(P.admin, ctx.drive.id, { capacity: 2 });
    await registerPublic(t.db, ctx.drive.slug, student(2), "1.1.1.1");
    const third: any = await registerPublic(t.db, ctx.drive.slug, student(3), "1.1.1.1");
    expect(third.status).toBe("late");
    const [late] = await t.db.select().from(campusStudents).where(eq(campusStudents.rollNo, "R3"));
    expect(late.status).toBe("late");
    expect(late.late).toBe(true);
    const plain: any = await S.approveStudents(
      P.admin,
      ctx.drive.id,
      { all_pending: true },
      { dryRun: true },
    );
    expect(plain.would_approve).toBe(0);
    const on: any = await S.approveStudents(P.admin, ctx.drive.id, {
      all_pending: true,
      include_late: true,
    });
    expect(on.approved).toBe(1);
    await D.updateCampusDrive(P.admin, ctx.drive.id, { capacity: 100 });
  });

  it("a drive that asks for the TPO's approval holds students back until the TPO approves", async () => {
    await D.updateCampusDrive(P.admin, ctx.drive.id, { tpo_approval: true });
    await registerPublic(t.db, ctx.drive.slug, student(4), "1.1.1.1");
    const pv: any = await B.previewInvites(
      P.admin,
      ctx.drive.id,
      { channel: "link" },
      { dryRun: true },
    );
    expect(pv.skipped.awaiting_approval).toBe(1);
    const tpo = await T.resolveTpo(t.db, A.token);
    const r: any = await T.tpoApprove(tpo, ctx.drive.id, { all_pending: true });
    expect(r.approved).toBe(1);
    await D.updateCampusDrive(P.admin, ctx.drive.id, { tpo_approval: false });
  });
});

describe("the TPO portal: one college only", () => {
  it("shows only the officer's own college, drives and students, and never contact details or marks", async () => {
    await registerPublic(t.db, ctxB.drive.slug, student(50, "b"), "1.1.1.1");
    const tpoA = await T.resolveTpo(t.db, A.token);
    const tpoB = await T.resolveTpo(t.db, B2.token);
    const ovA = await T.tpoOverview(tpoA);
    const ovB = await T.tpoOverview(tpoB);
    expect(ovA.drives.map((d: any) => d.id)).not.toContain(ctxB.drive.id);
    expect(ovB.drives.map((d: any) => d.id)).toEqual([ctxB.drive.id]);
    const own = await T.tpoStudents(tpoA, ctx.drive.id);
    expect(own.students.length).toBeGreaterThan(0);
    const json = JSON.stringify(own);
    expect(json).not.toMatch(/example\.test|"email"|"phone"|test_percent":\s*\d/);
    expect(json).not.toContain("Pupil 50");
    // another college's drive looks exactly like a drive that does not exist
    await expect(T.tpoStudents(tpoA, ctxB.drive.id)).rejects.toMatchObject({ status: 404 });
    await expect(T.tpoStudents(tpoA, "11111111-1111-4111-8111-111111111111")).rejects.toMatchObject(
      { status: 404 },
    );
    await expect(
      T.tpoUpload(tpoA, ctxB.drive.id, {
        rows: [{ name: "Intruder One", email: "x@a.example.test" }],
      }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(T.tpoApprove(tpoA, ctxB.drive.id, { all_pending: true })).rejects.toMatchObject({
      status: 404,
    });
    // naming students of another college approves nothing
    const [other] = await t.db
      .select()
      .from(campusStudents)
      .where(eq(campusStudents.driveId, ctxB.drive.id));
    const none: any = await T.tpoApprove(tpoA, ctx.drive.id, { student_ids: [other.id] });
    expect(none.approved).toBe(0);
  });

  it("a magic link works for one officer: shown once, only a hash stored, expires, can be revoked", async () => {
    const rows = await t.db.select().from(tpoLinks).where(eq(tpoLinks.collegeId, A.college.id));
    expect(JSON.stringify(rows)).not.toContain(A.token);
    await expect(T.resolveTpo(t.db, "short")).rejects.toMatchObject({ status: 404 });
    await expect(T.resolveTpo(t.db, "A".repeat(43))).rejects.toMatchObject({ status: 404 });
    const extra: any = await T.issueTpoLink(P.admin, A.contact.id, { days: 1 });
    const tok = extra.link.split("/tpo/")[1];
    await T.resolveTpo(t.db, tok);
    await t.db
      .update(tpoLinks)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(tpoLinks.id, extra.link_id));
    await expect(T.resolveTpo(t.db, tok)).rejects.toMatchObject({ status: 404 });
    const rev: any = await T.revokeTpoLinks(P.admin, A.contact.id);
    expect(rev.revoked).toBeGreaterThan(0);
    await expect(T.resolveTpo(t.db, A.token)).rejects.toMatchObject({ status: 404 });
    // a new link for the next tests
    const fresh: any = await T.issueTpoLink(P.admin, A.contact.id);
    A.token = fresh.link.split("/tpo/")[1];
    await expect(T.issueTpoLink(P.viewer, A.contact.id)).rejects.toMatchObject({ status: 403 });
  });

  it("asking for a link by email gives the same answer for every address, and is rate limited", async () => {
    const known = await T.requestTpoLink(t.db, "tpo@alpha.example.test", "9.9.9.9");
    const unknown = await T.requestTpoLink(t.db, "nobody@elsewhere.example.test", "9.9.9.9");
    expect(known).toEqual(unknown);
    await T.requestTpoLink(t.db, "tpo@alpha.example.test", "9.9.9.9");
    await T.requestTpoLink(t.db, "tpo@alpha.example.test", "9.9.9.9");
    await expect(T.requestTpoLink(t.db, "tpo@alpha.example.test", "9.9.9.9")).rejects.toMatchObject(
      { status: 429 },
    );
    resetGuards();
  });

  it("uploads a list: repeats, bad rows and people already registered are counted, never doubled", async () => {
    const tpo = await T.resolveTpo(t.db, A.token);
    const rows = [student(60), student(61), student(60), { name: "X", email: "bad" }, student(1)];
    const r: any = await T.tpoUpload(tpo, ctx.drive.id, { rows });
    expect(r.added).toBe(2);
    expect(r.repeated_in_file).toBe(1);
    expect(r.invalid).toHaveLength(1);
    expect(r.already_registered).toBe(1);
    const again: any = await T.tpoUpload(tpo, ctx.drive.id, { rows: [student(60)] });
    expect(again.added).toBe(0);
    expect(again.already_registered).toBe(1);
  });
});

describe("test, results and the staff views", () => {
  it("invites, scores and publishes; the staff list follows blind mode and the contact privilege", async () => {
    const pv: any = await B.previewInvites(P.recruiter, ctx.drive.id, { channel: "link" });
    const sent: any = await B.confirmInvites(P.recruiter, ctx.drive.id, {
      batch_id: pv.batch_id,
      preview_hash: pv.preview_hash,
    });
    expect(sent.invited).toBeGreaterThan(3);
    await D.setCampusDriveStatus(P.recruiter, ctx.drive.id, "testing");
    let k = 0;
    for (const link of sent.links.slice(0, 4)) await takeTest(t.db, link, ctx.question.id, k++ < 3);
    const mid: any = await L.liveDashboard(P.coordinator, ctx.drive.id);
    expect(mid.test.submitted).toBe(4);
    const out: any = await D.setCampusDriveStatus(P.recruiter, ctx.drive.id, "results");
    expect(out.closed_testing.scored).toBe(4);
    // a person's own decision wins over the cut-off rule
    const tested = await t.db
      .select()
      .from(campusStudents)
      .where(and(eq(campusStudents.driveId, ctx.drive.id), eq(campusStudents.status, "tested")));
    const weak = tested.find((s) => Number(s.testPercent) === 0)!;
    await S.setDecision(P.recruiter, ctx.drive.id, {
      student_ids: [weak.id],
      result_status: "waitlisted",
      note: "Strong project work",
    });
    const plan: any = await R.previewResults(P.recruiter, ctx.drive.id, { cutoff_percent: 50 });
    expect(plan.counts).toEqual({ shortlisted: 3, waitlisted: 1, not_selected: 0 });
    // a stale preview is refused after the data moves
    await S.setDecision(P.recruiter, ctx.drive.id, {
      student_ids: [weak.id],
      result_status: "not_selected",
    });
    await expect(
      R.confirmResults(
        P.recruiter,
        ctx.drive.id,
        { batch_id: plan.batch_id, preview_hash: plan.preview_hash },
        { viaSession: true },
      ),
    ).rejects.toMatchObject({ status: 409 });
    const plan2: any = await R.previewResults(P.recruiter, ctx.drive.id, { cutoff_percent: 50 });
    await R.confirmResults(
      P.recruiter,
      ctx.drive.id,
      { batch_id: plan2.batch_id, preview_hash: plan2.preview_hash },
      { viaSession: true },
    );
    // published results are final here
    const again: any = await S.setDecision(
      P.recruiter,
      ctx.drive.id,
      { student_ids: [weak.id], result_status: "shortlisted" },
      { dryRun: true },
    );
    expect(again.already_published).toBe(1);
    // staff views: viewer sees no e-mail, recruiter does
    const asViewer: any = await S.listStudents(P.viewer, ctx.drive.id);
    expect(asViewer.students.every((s: any) => s.email === null)).toBe(true);
    const asRecruiter: any = await S.listStudents(P.recruiter, ctx.drive.id, {
      status: "shortlisted",
    });
    expect(asRecruiter.students[0].email).toMatch(/@/);
    await expect(S.listStudents(P.interviewer, ctx.drive.id)).rejects.toMatchObject({
      status: 403,
    });
  }, 60_000);
});

describe("interviews, offers and messages", () => {
  it("plans slots over panels in turn and rooms fill slot after slot", () => {
    const plan = B.planSchedule(
      [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }],
      [{ name: "P1" }, { name: "P2" }],
      Date.parse("2026-11-02T04:00:00Z"),
      20,
    );
    expect(plan.map((p) => p.panelIdx)).toEqual([0, 1, 0, 1, 0]);
    expect(plan[2].startsAt.toISOString()).toBe("2026-11-02T04:20:00.000Z");
    expect(plan[3].startsAt.toISOString()).toBe("2026-11-02T04:20:00.000Z");
    expect(plan[4].startsAt.toISOString()).toBe("2026-11-02T04:40:00.000Z");
  });

  it("books the shortlist across two panels and reports a clash per student instead of failing the lot", async () => {
    const people = [P.interviewer.userId!, P.manager.userId!];
    const start = new Date(Date.now() + 3 * 86_400_000);
    start.setUTCHours(5, 0, 0, 0); // 10:30 in India: inside working hours
    const body = {
      start: start.toISOString(),
      slot_minutes: 20,
      panels: [
        { name: "Panel A", room: "Room 1", user_ids: [people[0]] },
        { name: "Panel B", room: "Room 2", user_ids: [people[1]] },
      ],
    };
    const pv: any = await B.previewSchedule(P.coordinator, ctx.drive.id, body);
    expect(pv.would_schedule).toBe(3);
    expect(pv.panels.map((p: any) => p.students)).toEqual([2, 1]);
    const done: any = await B.confirmSchedule(P.coordinator, ctx.drive.id, {
      batch_id: pv.batch_id,
      preview_hash: pv.preview_hash,
    });
    expect(done.scheduled + done.failed.length).toBe(3);
    expect(done.scheduled).toBeGreaterThan(0);
    await expect(
      B.confirmSchedule(P.coordinator, ctx.drive.id, {
        batch_id: pv.batch_id,
        preview_hash: pv.preview_hash,
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(B.previewSchedule(P.viewer, ctx.drive.id, body)).rejects.toMatchObject({
      status: 403,
    });
  });

  it("offers need a person in the app and go to the approval chain; pay is never stored in the clear", async () => {
    const body = {
      designation: "Associate Engineer",
      location: "Pune",
      joining_date: iso(Date.now() + 120 * 86_400_000).slice(0, 10),
      compensation: {
        annual_ctc: 650000,
        components: [{ name: "Fixed", kind: "earning", annual: 650000 }],
      },
    };
    const pv: any = await B.previewOffers(P.recruiter, ctx.drive.id, body as any);
    expect(pv.would_create).toBe(3);
    const [batch] = await t.db
      .select()
      .from(campusBatches)
      .where(eq(campusBatches.id, pv.batch_id));
    expect(JSON.stringify(batch)).not.toContain("650000");
    await expect(
      B.confirmOffers(
        P.recruiter,
        ctx.drive.id,
        { batch_id: pv.batch_id, preview_hash: pv.preview_hash },
        { viaSession: false },
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      B.confirmOffers(
        P.coordinator,
        ctx.drive.id,
        { batch_id: pv.batch_id, preview_hash: pv.preview_hash },
        { viaSession: true },
      ),
    ).rejects.toMatchObject({ status: 403 });
    const out: any = await B.confirmOffers(
      P.recruiter,
      ctx.drive.id,
      { batch_id: pv.batch_id, preview_hash: pv.preview_hash },
      { viaSession: true },
    );
    expect(out.created).toBe(3);
    const o = await t.db.select().from(offers).where(eq(offers.jobId, ctx.job.id));
    expect(o).toHaveLength(3);
    expect(o.every((x) => x.status === "pending_approval")).toBe(true);
    const [hired] = await t.db
      .select()
      .from(applications)
      .where(and(eq(applications.jobId, ctx.job.id), eq(applications.status, "hired")));
    expect(hired).toBeUndefined();
    // the students are marked and a second run offers nobody again
    const again: any = await B.previewOffers(P.recruiter, ctx.drive.id, body as any, {
      dryRun: true,
    });
    expect(again.would_create).toBe(0);
  });

  it("a stage message becomes a bulk send in the hub that is not sent until a person confirms; opt-outs drop out", async () => {
    await useProviders(t, P.admin, { email: ["stub_a"], whatsapp: ["stub_a"], sms: ["stub_a"] });
    const tpl: any = await createTemplate(P.recruiter, {
      key: "campus-hello",
      name: "Campus hello",
      channel: "email",
      language: "en",
      category: "utility",
      subject: "Hello",
      body: "Hi {{candidate.first_name}}, a note about the drive.",
    } as any);
    await submitTemplate(P.recruiter, tpl.id, {} as any);
    await approveTemplate(P.admin, tpl.id);
    const regs = await t.db
      .select()
      .from(campusStudents)
      .where(
        and(eq(campusStudents.driveId, ctx.drive.id), eq(campusStudents.status, "not_selected")),
      );
    // a student who opted out is not in the audience
    const out = await t.db
      .select()
      .from(campusStudents)
      .where(eq(campusStudents.driveId, ctx.drive.id));
    const victim = out.find((s) => s.status === "no_show") ?? out[0];
    await recordOptOut(t.db, {
      workspaceId: t.workspaceId,
      candidateId: victim.candidateId,
      channel: "all",
      address: { channel: "email", value: "pupil@x.example.test" },
      legalBasis: "withdrawal",
      source: "test",
    } as any);
    const pv: any = await B.previewStageMessage(P.recruiter, ctx.drive.id, {
      status: victim.status as any,
      channel: "email",
      template_id: tpl.id,
    });
    expect(pv.bulk_send.preview.will_send).toBe(pv.students - 1);
    const sentBefore = await t.db
      .select()
      .from(commsMessages)
      .where(eq(commsMessages.bulkSendId, pv.bulk_send.id));
    expect(sentBefore).toHaveLength(0);
    const [bs] = await t.db
      .select()
      .from(commsBulkSends)
      .where(eq(commsBulkSends.id, pv.bulk_send.id));
    expect(bs.status).toBe("previewed");
    await expect(
      B.previewStageMessage(P.viewer, ctx.drive.id, {
        status: "registered",
        channel: "email",
        template_id: tpl.id,
      }),
    ).rejects.toMatchObject({ status: 403 });
    void regs;
  });
});

describe("check-in, the queue, the drive page and the talk", () => {
  it("sets up the Phase 3 queue, gives a walk-in a token, and the QR check-in shows on the dashboard", async () => {
    const setup: any = await D.enableWalkIn(P.coordinator, ctxB.drive.id, {
      slot_minutes: 15,
      capacity_per_slot: 5,
    });
    expect(setup.checkin_link).toMatch(/\/checkin\//);
    await expect(D.enableWalkIn(P.coordinator, ctxB.drive.id, {})).rejects.toMatchObject({
      status: 409,
    });
    const w: any = await L.walkInStudent(P.coordinator, ctxB.drive.id, {
      student: { name: "Walk In Person", email: "walkin1@b.example.test", phone: "9811111111" },
    });
    expect(w.queue_token).toBe(1);
    const again: any = await L.walkInStudent(P.coordinator, ctxB.drive.id, {
      student_id: w.student_id,
    });
    expect(again.queue_token).toBe(1);
    const token = setup.checkin_link.split("/checkin/")[1];
    await publicCheckin(t.db, token, { token_number: 1, phone_last4: "1111" });
    const dash: any = await L.liveDashboard(P.coordinator, ctxB.drive.id);
    expect(dash.totals.checked_in).toBe(1);
    expect(dash.queue.waiting).toBe(1);
    const next: any = await L.callNextStudent(P.coordinator, ctxB.drive.id, [
      P.interviewer.userId!,
    ]);
    expect(next.called.token).toBe(1);
  });

  it("writes the drive page and the talk from the job, publishes only for an open job, no em dashes", async () => {
    const gen: any = await M.generateMicrosite(P.recruiter, ctx.drive.id);
    expect(gen.microsite.headline).toMatch(/Campus Role/);
    const edit: any = await M.updateMicrosite(P.recruiter, ctx.drive.id, {
      subhead: "Join us on campus.",
    });
    expect(edit.microsite.subhead).toBe("Join us on campus.");
    const talk: any = await M.talkMaterial(P.viewer, ctx.drive.id);
    expect(talk.slides.length).toBeGreaterThanOrEqual(6);
    expect(JSON.stringify(talk) + JSON.stringify(gen)).not.toContain("—");
    const off: any = await M.publishMicrosite(P.recruiter, ctx.drive.id, false);
    expect(off.published).toBe(false);
    await expect(
      registerPublic(t.db, ctx.drive.slug, student(900), "1.1.1.1"),
    ).rejects.toMatchObject({ status: 404 });
    await M.publishMicrosite(P.recruiter, ctx.drive.id, true);
  });
});

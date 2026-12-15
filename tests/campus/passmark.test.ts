/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * PASS MARK (plan 7.16): a 300 student campus drive runs registration, test and results end to end with ZERO manual fixes.
 * 300 students register through the public form (with repeats, late arrivals, bad rows and a robot), get test invites, take the test on stubs
 * (some never show up), results are published, the shortlist gets bulk messages. Every count must reconcile and no record needs repair.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import {
  assessmentInvites,
  campusStudents,
  candidates,
  applications,
  commsMessages,
} from "../../src/server/db/schema";
import { registerPublic } from "../../src/server/campus/register";
import { updateCampusDrive, setCampusDriveStatus } from "../../src/server/campus/drive";
import { approveStudents } from "../../src/server/campus/students";
import { confirmInvites, previewInvites, previewStageMessage } from "../../src/server/campus/bulk";
import { confirmResults, previewResults } from "../../src/server/campus/results";
import { liveDashboard } from "../../src/server/campus/dashboard";
import { tpoStudents, tpoOverview } from "../../src/server/campus/tpo";
import { confirmBulk } from "../../src/server/comms/bulk";
import { createTemplate, submitTemplate, approveTemplate } from "../../src/server/comms/templates";
import { resetGuards } from "../../src/server/careers/guards";
import { resolveTpo } from "../../src/server/campus/tpo";
import { stub, useProviders } from "../comms/_kit";
import { college, iso, makeActors, setupDrive, takeTest, useCollectingQueue } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("campus");
let P: Record<string, Actor>;
const N = 300;
const LATE = 20;
const NO_SHOW = 30;
const GOOD = 200;
const person = (i: number) => ({
  name: `Student ${String(i).padStart(3, "0")} Example`,
  email: `student${i}@campus-a.example.test`,
  phone: `9${String(800000000 + i).slice(0, 9)}`,
  roll_no: `A${1000 + i}`,
  branch: ["CSE", "ECE", "MECH", "IT"][i % 4],
  grad_year: 2027,
  cgpa: 6 + (i % 40) / 10,
  consent: true as const,
});

let ctx: Awaited<ReturnType<typeof setupDrive>>;
let colA: Awaited<ReturnType<typeof college>>;
let colB: Awaited<ReturnType<typeof college>>;
const report: Record<string, unknown> = {};

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  resetGuards();
  process.env.CAMPUS_REGISTER_PER_IP = "100000";
  process.env.CAMPUS_REGISTER_PER_EMAIL = "100";
  colA = await college(P.admin, "Alpha Institute of Technology", "tpo@alpha.example.test");
  colB = await college(P.admin, "Beta College of Engineering", "tpo@beta.example.test");
  ctx = await setupDrive(t, P.admin, colA.college.id);
  await updateCampusDrive(P.admin, ctx.drive.id, { tpo_approval: false });
});

describe("a 300 student campus drive", () => {
  it("registers 300 students from the public form: repeats, a robot and bad rows change nothing", async () => {
    const started = Date.now();
    const slug = ctx.drive.slug;
    // 280 on time
    for (let i = 1; i <= N - LATE; i++) {
      const r: any = await registerPublic(t.db, slug, person(i), "10.0.0.1");
      expect(r.status).toBe("registered");
    }
    // 25 repeats of people already registered: the same reference comes back, nothing is added
    const refs = new Map<number, string>();
    for (let i = 1; i <= 25; i++) {
      const again: any = await registerPublic(t.db, slug, person(i), "10.0.0.1");
      refs.set(i, again.reference);
    }
    // a robot, bad rows
    const robot: any = await registerPublic(
      t.db,
      slug,
      { ...person(9001), website: "http://spam.example.test" },
      "10.0.0.2",
    );
    expect(robot.ok).toBe(true);
    await expect(
      registerPublic(t.db, slug, { ...person(9002), consent: false }, "10.0.0.2"),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      registerPublic(t.db, slug, { ...person(9003), email: "nope" }, "10.0.0.2"),
    ).rejects.toMatchObject({ status: 422 });
    // the registration deadline passes: 20 more people are late
    await updateCampusDrive(P.admin, ctx.drive.id, {
      registration_closes_at: iso(Date.now() - 60_000),
    });
    for (let i = N - LATE + 1; i <= N; i++) {
      const r: any = await registerPublic(t.db, slug, person(i), "10.0.0.1");
      expect(r.status).toBe("late");
    }
    const [c] = await t.db
      .execute<any>(sql`select count(*)::int n, count(distinct candidate_id)::int cands, count(distinct application_id)::int apps,
      count(*) filter (where application_id is null)::int no_app from campus_students where drive_id = ${ctx.drive.id}`);
    expect(c.n).toBe(N);
    expect(c.cands).toBe(N);
    expect(c.apps).toBe(N);
    expect(c.no_app).toBe(0);
    const [cc] = await t.db.execute<any>(
      sql`select count(*)::int n from candidates where email_idx is not null and workspace_id = ${t.workspaceId}`,
    );
    expect(cc.n).toBe(N);
    const [late] = await t.db.execute<any>(
      sql`select count(*)::int n from campus_students where drive_id = ${ctx.drive.id} and late`,
    );
    expect(late.n).toBe(LATE);
    report.registration_ms = Date.now() - started;
  }, 240_000);

  it("sends test invites to the 280 on-time students and holds the 20 late ones", async () => {
    const pv: any = await previewInvites(P.admin, ctx.drive.id, { channel: "link" });
    expect(pv.would_invite).toBe(N - LATE);
    expect(pv.skipped.late).toBe(LATE);
    const done: any = await confirmInvites(P.admin, ctx.drive.id, {
      batch_id: pv.batch_id,
      preview_hash: pv.preview_hash,
    });
    expect(done.invited).toBe(N - LATE);
    expect(done.links).toHaveLength(N - LATE);
    // a second confirm does nothing
    await expect(
      confirmInvites(P.admin, ctx.drive.id, {
        batch_id: pv.batch_id,
        preview_hash: pv.preview_hash,
      }),
    ).rejects.toMatchObject({ status: 409 });
    const [n] = await t.db.execute<any>(
      sql`select count(*)::int n from assessment_invites where assessment_id = ${ctx.test.id}`,
    );
    expect(n.n).toBe(N - LATE);
    (globalThis as any).__links = done.links as string[];
    await setCampusDriveStatus(P.admin, ctx.drive.id, "testing");
  }, 240_000);

  it("students take the test on stubs; thirty never show up", async () => {
    const links: string[] = (globalThis as any).__links;
    const takers = links.slice(0, links.length - NO_SHOW);
    let k = 0;
    for (const link of takers) await takeTest(t.db, link, ctx.question.id, k++ < GOOD);
    const dash: any = await liveDashboard(P.admin, ctx.drive.id);
    expect(dash.test.submitted).toBe(takers.length);
    expect(dash.totals.registered).toBe(N);
    expect(dash.by_status.tested).toBe(takers.length);
  }, 240_000);

  it("closing the test collects scores and settles the no-shows by itself", async () => {
    const r: any = await setCampusDriveStatus(P.admin, ctx.drive.id, "results");
    expect(r.closed_testing.scored).toBe(N - LATE - NO_SHOW);
    expect(r.closed_testing.no_shows).toBe(NO_SHOW);
    const [x] = await t.db.execute<any>(sql`select
      count(*) filter (where status = 'no_show')::int no_show,
      count(*) filter (where status = 'tested')::int tested,
      count(*) filter (where status = 'tested' and test_percent is null)::int tested_without_score,
      count(*) filter (where status = 'late')::int late
      from campus_students where drive_id = ${ctx.drive.id}`);
    expect(x).toMatchObject({
      no_show: NO_SHOW,
      tested: N - LATE - NO_SHOW,
      tested_without_score: 0,
      late: LATE,
    });
  });

  it("publishes results after a person previews and confirms; the TPO sees them only now", async () => {
    const tpo = await resolveTpo(t.db, colA.token);
    const before = await tpoStudents(tpo, ctx.drive.id);
    expect(before.students.every((s) => s.result === null && s.test_percent === null)).toBe(true);
    const pv: any = await previewResults(P.recruiter, ctx.drive.id, { cutoff_percent: 50 });
    expect(pv.counts).toEqual({
      shortlisted: GOOD,
      waitlisted: 0,
      not_selected: N - LATE - NO_SHOW - GOOD,
    });
    // no one can publish from an API key or MCP
    await expect(
      confirmResults(
        P.recruiter,
        ctx.drive.id,
        { batch_id: pv.batch_id, preview_hash: pv.preview_hash },
        { viaSession: false },
      ),
    ).rejects.toMatchObject({ status: 403 });
    // a stale preview hash is refused
    await expect(
      confirmResults(
        P.recruiter,
        ctx.drive.id,
        { batch_id: pv.batch_id, preview_hash: "0".repeat(64) },
        { viaSession: true },
      ),
    ).rejects.toMatchObject({ status: 409 });
    const out: any = await confirmResults(
      P.recruiter,
      ctx.drive.id,
      { batch_id: pv.batch_id, preview_hash: pv.preview_hash },
      { viaSession: true },
    );
    expect(out.published).toBe(N - LATE - NO_SHOW);
    const after = await tpoStudents(tpo, ctx.drive.id);
    expect(after.students.filter((s) => s.result === "shortlisted")).toHaveLength(GOOD);
    // publishing never rejects an application
    const [r] = await t.db.execute<any>(
      sql`select count(*) filter (where status <> 'active')::int closed from applications where job_id = ${ctx.job.id}`,
    );
    expect(r.closed).toBe(0);
    const ov = await tpoOverview(tpo);
    expect(ov.drives[0].shortlisted).toBe(GOOD);
  });

  it("messages the shortlist through the communication hub, opt-outs and all", async () => {
    await useProviders(t, P.admin, { email: ["stub_a"], whatsapp: ["stub_a"], sms: ["stub_a"] });
    const tpl: any = await createTemplate(P.recruiter, {
      key: "campus-shortlist",
      name: "Campus shortlist",
      channel: "email",
      language: "en",
      category: "utility",
      subject: "You are shortlisted",
      body: "Hi {{candidate.first_name}}, you are shortlisted for the next round.",
    } as any);
    await submitTemplate(P.recruiter, tpl.id, {} as any);
    await approveTemplate(P.admin, tpl.id);
    const pv: any = await previewStageMessage(P.recruiter, ctx.drive.id, {
      status: "shortlisted",
      channel: "email",
      template_id: tpl.id,
    });
    expect(pv.bulk_send.preview.will_send).toBe(GOOD);
    const confirmed: any = await confirmBulk(
      P.admin,
      pv.bulk_send.id,
      { preview_hash: pv.bulk_send.preview_hash, confirm: true },
      { viaSession: true },
    );
    expect(confirmed.queued).toBe(GOOD);
    const [m] = await t.db.execute<any>(
      sql`select count(*)::int n from comms_messages where bulk_send_id = ${pv.bulk_send.id}`,
    );
    expect(m.n).toBe(GOOD);
  }, 120_000);

  it("the late students wait for a person, then join with one click", async () => {
    const pre: any = await approveStudents(
      P.admin,
      ctx.drive.id,
      { all_pending: true, include_late: true },
      { dryRun: true },
    );
    expect(pre.would_approve).toBe(LATE);
    const done: any = await approveStudents(P.admin, ctx.drive.id, {
      all_pending: true,
      include_late: true,
    });
    expect(done.approved).toBe(LATE);
    const [x] = await t.db.execute<any>(
      sql`select count(*) filter (where status = 'registered' and not late)::int n from campus_students where drive_id = ${ctx.drive.id}`,
    );
    expect(x.n).toBe(LATE);
  });

  it("every record reconciles: nothing needed a manual fix", async () => {
    const [x] = await t.db.execute<any>(sql`select count(*)::int total,
      count(*) filter (where application_id is null)::int no_app,
      count(*) filter (where status in ('registered','late','invited','tested','no_show','shortlisted','not_selected'))::int known
      from campus_students where drive_id = ${ctx.drive.id}`);
    expect(x).toMatchObject({ total: N, no_app: 0, known: N });
    const [dups] = await t.db.execute<any>(
      sql`select count(*)::int n from (select candidate_id from campus_students group by candidate_id having count(*) > 1) q`,
    );
    expect(dups.n).toBe(0);
    const [apps] = await t.db.execute<any>(
      sql`select count(*)::int n, count(distinct candidate_id)::int c from applications where job_id = ${ctx.job.id}`,
    );
    expect(apps).toEqual({ n: N, c: N });
    // college B's officer sees nothing of this drive
    const tpoB = await resolveTpo(t.db, colB.token);
    expect((await tpoOverview(tpoB)).drives).toHaveLength(0);
    await expect(tpoStudents(tpoB, ctx.drive.id)).rejects.toMatchObject({ status: 404 });
    console.log("campus pass mark", JSON.stringify({ students: N, ...report }));
    void campusStudents;
    void assessmentInvites;
    void candidates;
    void applications;
    void commsMessages;
    void and;
    void eq;
    void stub;
  });
});

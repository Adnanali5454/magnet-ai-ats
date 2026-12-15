/* eslint-disable @typescript-eslint/no-explicit-any */
/** Review fixes (Phase 6 round 2): public forms and TPO lists cannot forge consent or link strangers, blind mode in the student list, replay bodies, caps, timing. */
import { beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeKeys, v1 } from "../helpers/p4-http";
import { campusStudents, consents, idempotencyKeys, tpoLinks } from "../../src/server/db/schema";
import * as C from "../../src/server/ats/candidates";
import * as S from "../../src/server/campus/students";
import * as T from "../../src/server/campus/tpo";
import { registerPublic } from "../../src/server/campus/register";
import { setBlindMode } from "../../src/server/screening/blind";
import { resetGuards } from "../../src/server/careers/guards";
import { purgeIdempotency } from "../../src/server/rest/idempotency";
import { college, makeActors, setupDrive, useCollectingQueue } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("campus_fixes");
let P: Record<string, Actor>;
let A: Awaited<ReturnType<typeof college>>;
let B2: Awaited<ReturnType<typeof college>>;
let ctx: Awaited<ReturnType<typeof setupDrive>>;
let ctxB: Awaited<ReturnType<typeof setupDrive>>;
let keys: Record<string, string>;

const form = (i: number, extra: Record<string, unknown> = {}) => ({
  name: `Fix Pupil ${i}`,
  email: `fixpupil${i}@a.example.test`,
  phone: `98${String(10000000 + i)}`,
  roll_no: `FX${i}`,
  consent: true as const,
  ...extra,
});
const consentsOf = (candidateId: string) =>
  t.db.select().from(consents).where(eq(consents.candidateId, candidateId));

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  resetGuards();
  process.env.CAMPUS_REGISTER_PER_IP = "100000";
  process.env.CAMPUS_REGISTER_PER_EMAIL = "100";
  keys = await makeKeys(t, P);
  A = await college(P.admin, "Fix Alpha", "tpo@fixalpha.example.test");
  B2 = await college(P.admin, "Fix Beta", "tpo@fixbeta.example.test");
  ctx = await setupDrive(t, P.admin, A.college.id);
  ctxB = await setupDrive(t, P.admin, B2.college.id);
});

describe("an existing candidate is never spoken for", () => {
  it("public registration with their e-mail or phone writes no consent, links nothing and answers like a new one", async () => {
    const made: any = await C.createCandidate(P.recruiter, {
      fullName: "Already Here",
      email: "already.here@example.test",
      phone: "9877700001",
    });
    const id = made.candidate.id as string;
    const before = (await consentsOf(id)).length;
    const fresh: any = await registerPublic(t.db, ctx.drive.slug, form(900), "5.5.5.5");
    const byEmail: any = await registerPublic(
      t.db,
      ctx.drive.slug,
      form(901, { email: "already.here@example.test", whatsapp_ok: true }),
      "5.5.5.5",
    );
    const byPhone: any = await registerPublic(
      t.db,
      ctx.drive.slug,
      form(902, { phone: "9877700001", whatsapp_ok: true }),
      "5.5.5.5",
    );
    expect(byEmail.message).toBe(fresh.message);
    expect(byPhone.status).toBe(fresh.status);
    expect(Object.keys(byEmail).sort()).toEqual(Object.keys(fresh).sort());
    expect((await consentsOf(id)).length).toBe(before);
    const linked = await t.db
      .select()
      .from(campusStudents)
      .where(eq(campusStudents.candidateId, id));
    expect(linked).toHaveLength(0);
  });

  it("a new candidate still gets consent from the form", async () => {
    await registerPublic(t.db, ctx.drive.slug, form(903, { whatsapp_ok: true }), "5.5.5.5");
    const [s] = await t.db.execute<any>(
      sql`select cs.candidate_id from campus_students cs join candidates c on c.id = cs.candidate_id where cs.drive_id = ${ctx.drive.id} and cs.roll_no = 'FX903'`,
    );
    const rows = await consentsOf(s.candidate_id);
    expect(rows.some((r) => r.purpose === "processing" && r.given)).toBe(true);
    expect(rows.some((r) => r.purpose === "whatsapp" && r.given)).toBe(true);
  });

  it("a TPO list never links another college's candidate and never shows a name from the candidate record", async () => {
    // a student of college B, registered on B's drive
    await registerPublic(
      t.db,
      ctxB.drive.slug,
      form(910, { name: "Beta Private Name" }),
      "6.6.6.6",
    );
    const other = await T.resolveTpo(t.db, A.token);
    const mine = await T.tpoUpload(other, ctx.drive.id, {
      rows: [
        { name: "Typed By TPO", email: "fixpupil910@a.example.test", roll_no: "T1" },
        { name: "Honest Student", email: "honest.student@a.example.test", roll_no: "T2" },
      ],
    });
    expect(mine).toMatchObject({ added: 1, already_registered: 1 });
    const list: any = await T.tpoStudents(other, ctx.drive.id);
    const names = list.students.map((s: any) => s.name).join("|");
    expect(names).toContain("Honest Student");
    expect(names).not.toContain("Beta Private Name");
    expect(names).not.toContain("Typed By TPO");
    const [n] = await t.db.execute<any>(
      sql`select count(*)::int n from campus_students cs join candidates c on c.id = cs.candidate_id where cs.drive_id = ${ctx.drive.id} and c.full_name = 'Beta Private Name'`,
    );
    expect(n.n).toBe(0);
  });
});

describe("blind mode in the student list", () => {
  it("hides name, e-mail and roll number and a search cannot confirm a name or roll number", async () => {
    await registerPublic(t.db, ctx.drive.slug, form(920, { name: "Zed Secretname" }), "7.7.7.7");
    await setBlindMode(P.admin, ctx.job.id, true);
    const all: any = await S.listStudents(P.recruiter, ctx.drive.id);
    const row = all.students.find((s: any) => s.reference && s.status);
    expect(all.students.length).toBeGreaterThan(0);
    expect(JSON.stringify(all)).not.toContain("Zed Secretname");
    expect(all.students.every((s: any) => s.email === null && s.roll_no === null)).toBe(true);
    expect(row.name).toMatch(/^Candidate|^[A-Z]/);
    const byName: any = await S.listStudents(P.recruiter, ctx.drive.id, { q: "Secretname" });
    expect(byName.total).toBe(0);
    const byRoll: any = await S.listStudents(P.recruiter, ctx.drive.id, { q: "FX920" });
    expect(byRoll.total).toBe(0);
    await setBlindMode(P.admin, ctx.job.id, false);
    const open: any = await S.listStudents(P.recruiter, ctx.drive.id, { q: "Secretname" });
    expect(open.total).toBe(1);
  });
});

describe("one-time secrets in the idempotency table", () => {
  it("a TPO link is not stored; a replay says so; old rows are purged", async () => {
    const key = `tpo-link-${Date.now()}`;
    const go = () =>
      v1(
        keys.recruiter,
        "POST",
        `/campus/contacts/${A.contact.id}/portal-link`,
        {},
        {
          "idempotency-key": key,
        },
      );
    const first = await go();
    expect(first.status).toBe(200);
    const token = String(first.body.data.link).split("/tpo/")[1];
    expect(token).toHaveLength(43);
    const rows = await t.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, key));
    expect(rows).toHaveLength(1);
    expect(rows[0].responseBody ?? "").not.toContain(token);
    const again = await go();
    expect(JSON.stringify(again.body)).not.toContain(token);
    expect(again.body.data.redacted).toBe(true);
    await t.db.update(idempotencyKeys).set({ createdAt: new Date(Date.now() - 3 * 86_400_000) });
    expect(await purgeIdempotency(t.db)).toBeGreaterThan(0);
  });
});

describe("registration abuse guards", () => {
  it("a per-drive hourly cap answers 429 and leaves an audit row", async () => {
    resetGuards();
    process.env.CAMPUS_REGISTER_PER_DRIVE_HOUR = "3";
    try {
      for (let i = 0; i < 3; i++)
        await registerPublic(t.db, ctxB.drive.slug, form(930 + i), `8.8.8.${i}`);
      await expect(
        registerPublic(t.db, ctxB.drive.slug, form(940), "8.8.8.9"),
      ).rejects.toMatchObject({ status: 429 });
      const [a] = await t.db.execute<any>(
        sql`select count(*)::int n from audit_log where action = 'campus.registration_cap_reached' and entity_id = ${ctxB.drive.id}`,
      );
      expect(a.n).toBe(1);
    } finally {
      delete process.env.CAMPUS_REGISTER_PER_DRIVE_HOUR;
      resetGuards();
    }
  });

  it("asking for a TPO link answers before anything is looked up or sent", async () => {
    const before = await t.db.select().from(tpoLinks).where(eq(tpoLinks.contactId, A.contact.id));
    const r = await T.requestTpoLink(t.db, "tpo@fixalpha.example.test", "4.4.4.4");
    const same = await T.requestTpoLink(t.db, "nobody@fixalpha.example.test", "4.4.4.5");
    expect(r).toEqual(same);
    await T.flushTpoLinks();
    const after = await t.db.select().from(tpoLinks).where(eq(tpoLinks.contactId, A.contact.id));
    expect(after.length).toBe(before.length + 1);
    resetGuards();
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Regression tests for the Forms review findings (abuse of recovery, null IP, score bounds, AI review, job checks, scans, races, analytics). */
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeActors, openJob } from "../ats/_kit";
import { useCollectingQueue } from "../helpers/screening-kit";
import { resetGuards } from "../../src/server/careers/guards";
import { formsPublic } from "../../src/server/api/forms-http";
import { formFiles, formResponses, formViews, jobs } from "../../src/server/db/schema";
import { sentCandidateMessages } from "../../src/server/messaging/candidate-message";
import { recoverySweep } from "../../src/server/forms/recovery";
import { rescanFormFiles } from "../../src/server/forms/rescan";
import {
  createForm,
  duplicateForm,
  getForm,
  publishForm,
  reviewAiDraft,
  saveDraft,
  setAbTest,
  setRecovery,
  updateForm,
} from "../../src/server/forms/service";
import { aiDraftForm } from "../../src/server/forms/ai";
import { recordView, resumeResponse, ipAllows } from "../../src/server/forms/public";
import { signVariant, stampSetCookie, variantCookieName } from "../../src/server/forms/common";
import { FakeVirusScanner, setVirusScanner } from "../../src/server/intake/virus";
import {
  clampScore,
  normaliseAnswer,
  questionMax,
  questionScore,
  validateDefinition,
  hasErrors,
} from "../../src/lib/forms/logic";
import { FormDefinitionSchema, type Question } from "../../src/lib/forms/types";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("forms_fix");
let P: Record<string, Actor>;
let jobId = "";
const ORIGIN = "http://localhost:4100";
let ipn = 0;
const newIp = () => void ipn++;

const pub = async (
  slug: string,
  action: string,
  body?: unknown,
  extra: Record<string, string> = {},
  noIp = false,
) => {
  const res = await formsPublic(
    new Request(`${ORIGIN}/api/forms/public/${slug}${action ? `/${action}` : ""}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "content-type": "application/json",
        ...(noIp ? {} : { "x-forwarded-for": `10.1.${Math.floor(ipn / 250)}.${ipn % 250}` }),
        "user-agent": "Mozilla/5.0 (iPhone) Mobile",
        ...extra,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, body: (await res.json()) as any, headers: res.headers };
};

const FULL = (email: string, extra: Record<string, unknown> = {}, first = "Priya") => ({
  contact: { first_name: first, last_name: "Sharma", email, phone: "+919876543210" },
  city: "Pune",
  experience: 4,
  notice: 30,
  relocate: true,
  consent: true,
  consent_pool: true,
  ...extra,
});

async function liveJobForm(over: Record<string, unknown> = {}, linkJob = true) {
  const f: any = await createForm(P.recruiter, {
    name: `Apply ${Math.random().toString(36).slice(2, 6)}`,
    template: "job_application",
    job_id: linkJob ? jobId : undefined,
  });
  const d = f.variants.A.draft.definition;
  d.questions = d.questions.filter((q: any) => q.id !== "resume");
  await saveDraft(P.recruiter, f.id, d);
  if (Object.keys(over).length) await updateForm(P.recruiter, f.id, { settings: over as any });
  await publishForm(P.recruiter, f.id);
  return (await getForm(P.recruiter, f.id)) as any;
}
const oldSaves = (formId: string) =>
  t.db
    .update(formResponses)
    .set({ lastSavedAt: new Date(Date.now() - 30 * 3_600_000) })
    .where(eq(formResponses.formId, formId));

beforeAll(async () => {
  process.env.FORMS_MIN_MS_PER_ANSWER = "0";
  P = (await makeActors(t)) as never;
  useCollectingQueue();
  jobId = (await openJob(P.recruiter, { title: "Fix Role" })).id;
});
beforeEach(() => {
  resetGuards();
  setVirusScanner(undefined);
  newIp();
});

describe("1 recovery cannot be turned against a stranger", () => {
  it("never uses the typed name and sends at most two a day to one address", async () => {
    const live = await liveJobForm();
    for (let i = 0; i < 3; i++) {
      newIp();
      await pub(live.slug, "save", {
        answers: { contact: { first_name: "Mallory", email: "victim@example.test" } },
      });
    }
    await oldSaves(live.id);
    await setRecovery(P.recruiter, live.id, {
      enabled: false,
      body: "Hi {{name}}, carry on: {{link}}",
      approve: true,
    });
    await setRecovery(P.recruiter, live.id, { enabled: true });
    sentCandidateMessages.length = 0;
    const r = await recoverySweep(t.db);
    expect(r).toEqual({ sent: 2, skipped: 1 });
    const mails = sentCandidateMessages.filter((m) => m.channel === "email");
    expect(mails).toHaveLength(2);
    for (const m of mails) {
      expect(m.body).not.toContain("Mallory");
      expect(m.body).toMatch(/^Hi there, carry on:/);
    }
  });

  it("does not remind someone who already finished, and limits WhatsApp per number", async () => {
    const live = await liveJobForm();
    await pub(live.slug, "submit", { answers: FULL("done@example.test") });
    const tick = (email: string, phone: string) => ({
      contact: { first_name: "A", email, phone },
      consent_whatsapp: true,
    });
    newIp();
    await pub(live.slug, "save", { answers: tick("done@example.test", "+911111111111") });
    for (const [i, e] of ["w1", "w2", "w3"].entries()) {
      newIp();
      await pub(live.slug, "save", { answers: tick(`${e}@example.test`, "+912222222222") });
      void i;
    }
    await oldSaves(live.id);
    await setRecovery(P.recruiter, live.id, {
      enabled: false,
      body: "Carry on: {{link}}",
      approve: true,
    });
    await setRecovery(P.recruiter, live.id, { enabled: true });
    sentCandidateMessages.length = 0;
    await recoverySweep(t.db);
    const emails = sentCandidateMessages.filter((m) => m.channel === "email").map((m) => m.to);
    expect(emails).not.toContain("done@example.test");
    expect(sentCandidateMessages.filter((m) => m.channel === "whatsapp")).toHaveLength(2);
  });
});

describe("2 no shared bucket for an unknown address", () => {
  it("does not limit on a missing address and the server function passes the real one", async () => {
    expect(ipAllows("x", { ip: null, ua: "" }, 1, 1000)).toBe(true);
    expect(ipAllows("x", { ip: null, ua: "" }, 1, 1000)).toBe(true);
    const live = await liveJobForm();
    for (let i = 0; i < 70; i++) {
      const tok = `${i}`.padStart(32, "a");
      await expect(
        resumeResponse(t.db, live.slug, tok, { ip: null, ua: "" }),
      ).rejects.toMatchObject({ status: 404 });
    }
    const src = readFileSync("src/lib/forms-api.ts", "utf8");
    expect(src).not.toMatch(/ip:\s*null/);
    expect(src).toContain("x-forwarded-for");
  });
});

describe("3 scores stay bounded", () => {
  const q = (o: Partial<Question>): Question =>
    ({ id: "n", type: "number", title: "n", jumps: [], ...o }) as Question;
  it("clamps a question to its maximum and rejects absurd numbers", () => {
    const w = q({ weight: 2, min: 0, max: 10 });
    expect(questionScore(w, 10)).toBe(20);
    expect(questionScore(w, 1e12)).toBeLessThanOrEqual(questionMax(w));
    expect(questionScore(q({ weight: 1000 }), 1e300)).toBe(0);
    expect(normaliseAnswer(q({}), 1e12).ok).toBe(false);
    expect(clampScore(1e15)).toBe(9_999_999_999);
    expect(clampScore(Number.NaN)).toBe(0);
  });
  it("a weighted question without a maximum is a builder error", () => {
    const mk = (extra: Record<string, unknown>) =>
      FormDefinitionSchema.parse({
        title: "t",
        questions: [{ id: "n", type: "number", title: "How many", weight: 5, ...extra }],
        endings: [{ id: "end", title: "Thanks" }],
      });
    expect(hasErrors(validateDefinition(mk({})))).toBe(true);
    expect(hasErrors(validateDefinition(mk({ max: 10 })))).toBe(false);
    expect(hasErrors(validateDefinition(mk({ max: 1e9, weight: 1000 })))).toBe(true);
    const text = FormDefinitionSchema.parse({
      title: "t",
      questions: [{ id: "s", type: "short_text", title: "Say", weight: 5 }],
      endings: [{ id: "end", title: "Thanks" }],
    });
    expect(hasErrors(validateDefinition(text))).toBe(true);
  });
});

describe("4 AI drafts need a fresh human review of the current content", () => {
  const draft = async () =>
    (
      (await aiDraftForm(P.recruiter, {
        description: "Application form with resume, city, notice period",
        job_id: jobId,
      })) as any
    ).form.id as string;
  it("editing after the review, or copying, never skips it", async () => {
    const id = await draft();
    await reviewAiDraft(P.recruiter, id);
    // a copy of an unchanged, reviewed draft keeps the review
    const same: any = await duplicateForm(P.recruiter, id, "Same copy");
    expect(same.ai_drafted).toBe(true);
    expect(same.reviewed).toBe(true);
    // editing clears the review
    const f: any = await getForm(P.recruiter, id);
    const d = f.variants.A.draft.definition;
    d.welcome.title = "Changed after the review";
    await saveDraft(P.recruiter, id, d);
    expect(((await getForm(P.recruiter, id)) as any).reviewed).toBe(false);
    await expect(publishForm(P.recruiter, id)).rejects.toThrow(/review/);
    // a copy of an unreviewed AI draft is still an AI draft and still needs review
    const copy: any = await duplicateForm(P.recruiter, id, "Copy of draft");
    expect(copy.ai_drafted).toBe(true);
    expect(copy.reviewed).toBe(false);
    await expect(publishForm(P.recruiter, copy.id)).rejects.toThrow(/review/);
    await reviewAiDraft(P.recruiter, id);
    await publishForm(P.recruiter, id);
  });
  it("a review of old content does not cover content changed behind it", async () => {
    const id = await draft();
    await reviewAiDraft(P.recruiter, id);
    const f: any = await getForm(P.recruiter, id);
    const d = f.variants.A.draft.definition;
    d.welcome.title = "Sneaky";
    await t.db.execute(
      sql`update form_versions set definition = ${JSON.stringify(d)}::jsonb where form_id = ${id} and status = 'draft'`,
    );
    await expect(publishForm(P.recruiter, id)).rejects.toThrow(/review/);
  });
});

describe("5 a job from a form must be one the careers site would show", () => {
  const apply = async (slug: string, email: string, hidden?: Record<string, string>) => {
    newIp();
    const r = await pub(slug, "submit", { answers: FULL(email), hidden });
    expect(r.status).toBe(201);
    const [row] = await t.db
      .select()
      .from(formResponses)
      .where(
        sql`${formResponses.emailIdx} is not null and ${formResponses.formId} = (select id from forms where slug = ${slug})`,
      )
      .orderBy(sql`${formResponses.createdAt} desc`)
      .limit(1);
    return row;
  };
  it("hidden field job: hidden, unapproved or template jobs are not matched", async () => {
    const secret = await openJob(P.recruiter, { title: "Secret Role" });
    const live = await liveJobForm({}, false);
    await updateForm(P.recruiter, live.id, { settings: { job_id: null } as any });
    const code = secret.code as string;
    const ok = await apply(live.slug, "j1@example.test", { job: code });
    expect(ok.applicationId).not.toBeNull();
    await t.db.update(jobs).set({ careersVisible: false }).where(eq(jobs.id, secret.id));
    expect((await apply(live.slug, "j2@example.test", { job: code })).applicationId).toBeNull();
    await t.db
      .update(jobs)
      .set({ careersVisible: true, descriptionStatus: "draft" })
      .where(eq(jobs.id, secret.id));
    expect((await apply(live.slug, "j3@example.test", { job: code })).applicationId).toBeNull();
    await t.db
      .update(jobs)
      .set({ descriptionStatus: "approved", isTemplate: true })
      .where(eq(jobs.id, secret.id));
    expect((await apply(live.slug, "j4@example.test", { job: code })).applicationId).toBeNull();
  });
  it("a linked job that is no longer open takes no applications", async () => {
    const j = await openJob(P.recruiter, { title: "Closing Role" });
    const f: any = await createForm(P.recruiter, {
      name: "Linked",
      template: "job_application",
      job_id: j.id,
    });
    const d = f.variants.A.draft.definition;
    d.questions = d.questions.filter((q: any) => q.id !== "resume");
    await saveDraft(P.recruiter, f.id, d);
    await publishForm(P.recruiter, f.id);
    const g: any = await getForm(P.recruiter, f.id);
    expect((await apply(g.slug, "l1@example.test")).applicationId).not.toBeNull();
    await t.db.update(jobs).set({ status: "closed" }).where(eq(jobs.id, j.id));
    expect((await apply(g.slug, "l2@example.test")).applicationId).toBeNull();
  });
});

describe("6 uploads fail closed and are scanned again", () => {
  const upFile = async (slug: string, token: string, bytes: Uint8Array, q = "resume") => {
    const fd = new FormData();
    fd.set("token", token);
    fd.set("question", q);
    fd.set("file", new Blob([bytes as BlobPart]), "cv.pdf");
    const res = await formsPublic(
      new Request(`${ORIGIN}/api/forms/public/${slug}/upload`, {
        method: "POST",
        headers: { "x-forwarded-for": `10.2.0.${ipn % 250}` },
        body: fd,
      }),
    );
    return { status: res.status, body: (await res.json()) as any };
  };
  const PDF = new TextEncoder().encode("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");
  it("a scanner error rejects the file; no scanner stores it and the timer scans it later", async () => {
    const f: any = await createForm(P.recruiter, {
      name: "Scan",
      template: "job_application",
      job_id: jobId,
    });
    await publishForm(P.recruiter, f.id);
    const g: any = await getForm(P.recruiter, f.id);
    const s = await pub(g.slug, "save", { answers: { city: "Pune" } });
    setVirusScanner(new FakeVirusScanner(() => ({ status: "error", detail: "down" })));
    const bad = await upFile(g.slug, s.body.token, PDF);
    expect(bad.status).toBe(503);
    expect(await t.db.select().from(formFiles).where(eq(formFiles.formId, f.id))).toHaveLength(0);
    setVirusScanner(new FakeVirusScanner(() => ({ status: "skipped" })));
    expect((await upFile(g.slug, s.body.token, PDF)).status).toBe(201);
    const [row] = await t.db.select().from(formFiles).where(eq(formFiles.formId, f.id));
    expect(row.scan).toBe("skipped");
    setVirusScanner(new FakeVirusScanner(() => ({ status: "skipped" })));
    expect((await rescanFormFiles(t.db)).still_unscanned).toBe(1);
    setVirusScanner(new FakeVirusScanner(() => ({ status: "clean" })));
    expect((await rescanFormFiles(t.db)).clean).toBe(1);
    expect((await t.db.select().from(formFiles).where(eq(formFiles.id, row.id)))[0].scan).toBe(
      "clean",
    );
    // a file that turns out to be infected on the second look is blocked and deleted
    await t.db.update(formFiles).set({ scan: "skipped" }).where(eq(formFiles.id, row.id));
    setVirusScanner(
      new FakeVirusScanner(() => ({ status: "infected", signature: "Test.Signature" })),
    );
    expect((await rescanFormFiles(t.db)).infected).toBe(1);
    expect((await t.db.select().from(formFiles).where(eq(formFiles.id, row.id)))[0].scan).toBe(
      "infected",
    );
  });
});

describe("7 races, squatting and speed", () => {
  it("two simultaneous responses for one email: one finished, one parked, nobody is refused", async () => {
    const live = await liveJobForm();
    const send = (first: string) => {
      newIp();
      return pub(live.slug, "submit", { answers: FULL("race@example.test", {}, first) });
    };
    const [a, b] = await Promise.all([send("One"), send("Two")]);
    expect([a.status, b.status]).toEqual([201, 201]);
    const rows = await t.db
      .select()
      .from(formResponses)
      .where(and(eq(formResponses.formId, live.id)));
    const st = rows.map((r) => r.status).sort();
    expect(st).toEqual(["completed", "review"]);
    const parked = rows.find((r) => r.status === "review")!;
    expect(parked.candidateId).toBeNull();
    expect(parked.dedupeKey).toBeNull();
  });
  it("a squatter on someone's email cannot lock the real person out", async () => {
    const live = await liveJobForm();
    newIp();
    expect(
      (await pub(live.slug, "submit", { answers: FULL("real@example.test", {}, "Squatter") }))
        .status,
    ).toBe(201);
    newIp();
    const real = await pub(live.slug, "submit", { answers: FULL("real@example.test", {}, "Real") });
    expect(real.status).toBe(201);
    const rows = await t.db.select().from(formResponses).where(eq(formResponses.formId, live.id));
    expect(rows.filter((r) => r.status === "review")).toHaveLength(1);
  });
  it("a second send of the same saved response completes it once", async () => {
    const live = await liveJobForm();
    const s = await pub(live.slug, "save", { answers: { city: "Pune" } });
    const send = () => {
      newIp();
      return pub(live.slug, "submit", { token: s.body.token, answers: FULL("once@example.test") });
    };
    const out = await Promise.all([send(), send(), send()]);
    expect(out.map((o) => o.status)).toEqual([201, 201, 201]);
    const rows = await t.db.select().from(formResponses).where(eq(formResponses.formId, live.id));
    expect(rows.filter((r) => r.status === "completed")).toHaveLength(1);
    expect(rows).toHaveLength(1);
  });
  it("the response limit holds under simultaneous sends", async () => {
    const live = await liveJobForm({ response_limit: 2 });
    const sends = [1, 2, 3, 4, 5].map((i) => {
      newIp();
      return pub(live.slug, "submit", { answers: FULL(`lim${i}@example.test`) });
    });
    const out = await Promise.all(sends);
    expect(out.filter((o) => o.status === 201)).toHaveLength(2);
    const rows = await t.db.select().from(formResponses).where(eq(formResponses.formId, live.id));
    expect(rows.filter((r) => r.status === "completed")).toHaveLength(2);
  });
  it("the database refuses two finished responses for one email", async () => {
    const live = await liveJobForm();
    await pub(live.slug, "submit", { answers: FULL("db@example.test") });
    const [r] = await t.db.select().from(formResponses).where(eq(formResponses.formId, live.id));
    await expect(
      t.db.insert(formResponses).values({
        workspaceId: r.workspaceId,
        formId: r.formId,
        versionId: r.versionId,
        status: "completed",
        tokenHash: "x".repeat(64),
        emailIdx: r.emailIdx,
        dedupeKey: r.dedupeKey,
      }),
    ).rejects.toThrow();
  });
  it("a single POST that never opened the page is too fast to be a person", async () => {
    const live = await liveJobForm();
    process.env.FORMS_MIN_MS_PER_ANSWER = "250";
    try {
      newIp();
      expect(
        (await pub(live.slug, "submit", { answers: FULL("script@example.test") })).status,
      ).toBe(201);
      // a page opened an hour ago is plausible
      newIp();
      const cookie = stampSetCookie(live.slug, Date.now() - 3_600_000).split(";")[0];
      expect(
        (await pub(live.slug, "submit", { answers: FULL("human@example.test") }, { cookie }))
          .status,
      ).toBe(201);
      // a page opened a moment ago is not
      newIp();
      const fresh = stampSetCookie(live.slug, Date.now()).split(";")[0];
      await pub(live.slug, "submit", { answers: FULL("quick@example.test") }, { cookie: fresh });
    } finally {
      process.env.FORMS_MIN_MS_PER_ANSWER = "0";
    }
    const rows = await t.db.select().from(formResponses).where(eq(formResponses.formId, live.id));
    expect(rows.map((r) => r.status).sort()).toEqual(["completed", "spam", "spam"]);
  });
});

describe("8 analytics cannot be steered by a visitor", () => {
  it("the variant is assigned by the server and kept by a signed cookie", async () => {
    const f: any = await createForm(P.recruiter, { name: "AB fix", template: "walk_in" });
    await publishForm(P.recruiter, f.id);
    await setAbTest(P.recruiter, f.id, { enabled: true, weight_b: 100 });
    await publishForm(P.recruiter, f.id);
    const g: any = await getForm(P.recruiter, f.id);
    const name = variantCookieName(g.slug);
    // asking for A by link or by an unsigned cookie changes nothing
    expect((await pub(g.slug, "")).body.variant).toBe("B");
    expect((await pub(g.slug, "", undefined, { cookie: `${name}=A` })).body.variant).toBe("B");
    expect(
      (await pub(g.slug, "", undefined, { cookie: `${name}=A.forgedforgedforgedfor` })).body
        .variant,
    ).toBe("B");
    const first = await pub(g.slug, "");
    expect(first.headers.get("set-cookie")).toContain(`${name}=B.`);
    // a signed cookie the server gave out is honoured
    const signed = `${name}=${signVariant(g.slug, "A")}`;
    expect((await pub(g.slug, "", undefined, { cookie: signed })).body.variant).toBe("A");
    // a saved response takes the signed side, not the body's
    const s = await pub(g.slug, "save", {
      variant: "A",
      answers: { contact: { first_name: "x" } },
    });
    const [row] = await t.db
      .select()
      .from(formResponses)
      .where(and(eq(formResponses.formId, f.id)));
    expect(s.status).toBe(200);
    expect(row.variant).toBe("B");
  });
  it("client supplied visited questions are ignored", async () => {
    const live = await liveJobForm();
    await pub(live.slug, "save", {
      answers: { city: "Pune" },
      visited: ["notice", "experience", "relocate"],
      current: "city",
    });
    const [row] = await t.db.select().from(formResponses).where(eq(formResponses.formId, live.id));
    expect(row.visited).toEqual(["city"]);
  });
  it("page views are limited per address", async () => {
    const live = await liveJobForm();
    process.env.FORMS_VIEWS_PER_IP = "3";
    try {
      for (let i = 0; i < 8; i++)
        await recordView(
          t.db,
          { id: live.id, workspaceId: t.workspaceId },
          "A",
          "Mozilla/5.0",
          "10.7.7.7",
        );
      await recordView(
        t.db,
        { id: live.id, workspaceId: t.workspaceId },
        "A",
        "Mozilla/5.0",
        "10.7.7.8",
      );
    } finally {
      delete process.env.FORMS_VIEWS_PER_IP;
    }
    const rows = await t.db.select().from(formViews).where(eq(formViews.formId, live.id));
    expect(rows.reduce((n, r) => n + r.views, 0)).toBe(4);
  });
});

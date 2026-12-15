/* eslint-disable @typescript-eslint/no-explicit-any */
/** Candidate portal v1: a candidate sees only their own things, in plain words. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import {
  PDF,
  PNG,
  applicantInOfferStage,
  approvedOffer,
  makeActors,
  moreApplicants,
  standIn,
  useTempStorage,
} from "../verification/_kit";
import { cookieFor } from "../helpers/as-user";
import { PEOPLE } from "../ats/_kit";
import { handlePortalApi } from "../../src/server/api/portal-http";
import {
  CANDIDATE_COOKIE,
  createCandidateToken,
} from "../../src/server/security/candidate-session";
import { candidateContact } from "../../src/server/offers/common";
import { requestDocuments } from "../../src/server/verification/documents";
import * as O from "../../src/server/offers/service";
import { staffSay, staffThread } from "../../src/server/portal/messages";
import { dataRequests, interviews, offers, portalMessages } from "../../src/server/db/schema";
import { sentToConsole } from "../../src/server/messaging/login-message";
import { issueLogin, verifyMagicLink } from "../../src/server/auth/candidate";
import { resetGuards } from "../../src/server/careers/guards";
import * as A from "../../src/server/ats/applications";
import * as CRM from "../../src/server/ats/crm";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("portal");
const ORIGIN = "http://localhost:4100";
let P: Record<string, Actor>;
let world: Awaited<ReturnType<typeof standIn>>;
let jobId = "";

beforeAll(async () => {
  useTempStorage();
  P = (await makeActors(t)) as never;
  world = await standIn(t);
  jobId = (await applicantInOfferStage(P, "Portal Role")).job.id;
});
afterAll(async () => world.close());

interface Who {
  appId: string;
  candidateId: string;
  email: string;
  cookie: string;
}
async function person(): Promise<Who> {
  const x = await moreApplicants(P, jobId, "Portal Person");
  const c = await candidateContact(t.db, x.cand.id);
  return {
    appId: x.app.id,
    candidateId: x.cand.id,
    email: c!.email!,
    cookie: `${CANDIDATE_COOKIE}=${encodeURIComponent(createCandidateToken(c!.email!))}`,
  };
}
async function api(
  who: { cookie?: string } | null,
  method: string,
  path: string,
  body?: unknown,
  extra: Record<string, string> = {},
  raw?: Buffer,
) {
  const headers: Record<string, string> = { ...extra };
  if (who?.cookie) headers.cookie = who.cookie;
  if (method !== "GET") headers.origin = ORIGIN;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await handlePortalApi(
    new Request(`${ORIGIN}/api/portal${path}`, {
      method,
      headers,
      body: raw ? new Uint8Array(raw) : body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, body: (await res.json()) as any };
}

describe("signing in", () => {
  it("needs the candidate cookie: none, a staff cookie and a forged token are all refused", async () => {
    expect((await api(null, "GET", "/summary")).status).toBe(401);
    const staff = await cookieFor(PEOPLE.admin.email, PEOPLE.admin.role);
    expect((await api({ cookie: staff }, "GET", "/summary")).status).toBe(401);
    expect((await api({ cookie: `${CANDIDATE_COOKIE}=abc.def` }, "GET", "/summary")).status).toBe(
      401,
    );
    const w = await person();
    expect((await api({ cookie: w.cookie.slice(0, -2) + "xx" }, "GET", "/summary")).status).toBe(
      401,
    );
  });

  it("the magic link signs a real applicant in and shows their application", async () => {
    const w = await person();
    sentToConsole.length = 0;
    resetGuards();
    expect((await issueLogin(t.db, w.email)).ok).toBe(true);
    const link = new URL(sentToConsole.at(-1)!.link);
    const r = await verifyMagicLink(t.db, link.searchParams.get("token")!);
    expect(r).toEqual({ ok: true, email: w.email.toLowerCase() });
    const s = await api(
      { cookie: `${CANDIDATE_COOKIE}=${encodeURIComponent(createCandidateToken(w.email))}` },
      "GET",
      "/summary",
    );
    expect(s.body.applications).toHaveLength(1);
  });

  it("an address we do not know sees an empty, friendly page (no oracle)", async () => {
    const cookie = `${CANDIDATE_COOKIE}=${encodeURIComponent(createCandidateToken("nobody@example.test"))}`;
    const s = await api({ cookie }, "GET", "/summary");
    expect(s.status).toBe(200);
    expect(s.body.applications).toEqual([]);
    expect((await api({ cookie }, "GET", "/offers")).body.offers).toEqual([]);
    expect(
      (
        await api({ cookie }, "POST", "/messages", {
          application_id: "00000000-0000-4000-8000-000000000000",
          body: "hi",
        })
      ).status,
    ).toBe(404);
  });

  it("writes need the same origin", async () => {
    const w = await person();
    const res = await handlePortalApi(
      new Request(`${ORIGIN}/api/portal/consents`, {
        method: "POST",
        headers: {
          cookie: w.cookie,
          origin: "https://evil.example.test",
          "content-type": "application/json",
        },
        body: JSON.stringify({ purpose: "verification" }),
      }),
    );
    expect(res.status).toBe(403);
  });

  it("is rate limited per person", async () => {
    resetGuards();
    const w = await person();
    const codes: number[] = [];
    for (let i = 0; i < 250; i++) codes.push((await api(w, "GET", "/consents")).status);
    resetGuards();
    expect(codes).toContain(429);
  });
});

describe("application status in plain words", () => {
  it("shows a few friendly labels and nothing internal", async () => {
    const w = await person();
    await CRM.addNote(P.recruiter, w.candidateId, {
      body: "INTERNAL NOTE strong but expensive",
    } as never);
    const s = await api(w, "GET", "/summary");
    const a = s.body.applications[0];
    expect(a.job_title).toBe("Portal Role");
    expect(a.status).toBe("offer");
    expect(a.status_label).toBe("Offer stage");
    const dump = JSON.stringify(s.body);
    for (const secret of [
      "match_score",
      "knocked",
      "INTERNAL NOTE",
      "Technical round",
      "stage_id",
      "reason",
      "score",
    ])
      expect(dump).not.toContain(secret);
  });

  it("a rejected application says so without any reason; a withdrawn one says that", async () => {
    const w = await person();
    await A.rejectApplication(P.recruiter, w.appId, {
      reasonId: (await A.listReasons(P.recruiter, "reject"))[0].id,
      note: "Salary too high",
    } as never);
    const s = await api(w, "GET", "/summary");
    expect(s.body.applications[0].status_label).toBe("We are not moving forward");
    expect(JSON.stringify(s.body)).not.toMatch(/Salary|expect|reason/i);
    const v = await person();
    await A.withdrawApplication(P.recruiter, v.appId, {
      reasonId: (await A.listReasons(P.recruiter, "withdraw"))[0].id,
    } as never);
    expect((await api(v, "GET", "/summary")).body.applications[0].status_label).toBe(
      "You withdrew",
    );
  });

  it("only the candidate's own applications appear", async () => {
    const a = await person();
    const b = await person();
    const sa = await api(a, "GET", "/summary");
    const sb = await api(b, "GET", "/summary");
    expect(sa.body.applications.map((x: any) => x.id)).toEqual([a.appId]);
    expect(sb.body.applications.map((x: any) => x.id)).toEqual([b.appId]);
  });
});

describe("interviews", () => {
  it("lists upcoming scheduled interviews of this candidate only", async () => {
    const a = await person();
    const b = await person();
    const base = {
      workspaceId: t.workspaceId,
      jobId,
      type: "video",
      durationMin: 45,
      timezone: "Asia/Kolkata",
    };
    const soon = new Date(Date.now() + 2 * 86_400_000);
    await t.db.insert(interviews).values([
      {
        ...base,
        applicationId: a.appId,
        candidateId: a.candidateId,
        status: "scheduled",
        title: "Technical round",
        startsAt: soon,
        endsAt: new Date(soon.getTime() + 2_700_000),
        meetingUrl: "https://meet.example.test/abc",
      },
      {
        ...base,
        applicationId: a.appId,
        candidateId: a.candidateId,
        status: "cancelled",
        title: "Old one",
        startsAt: soon,
        endsAt: soon,
      },
      {
        ...base,
        applicationId: a.appId,
        candidateId: a.candidateId,
        status: "scheduled",
        title: "Past",
        startsAt: new Date(Date.now() - 5 * 86_400_000),
        endsAt: new Date(Date.now() - 5 * 86_400_000),
      },
      {
        ...base,
        applicationId: b.appId,
        candidateId: b.candidateId,
        status: "scheduled",
        title: "Someone else",
        startsAt: soon,
        endsAt: soon,
      },
    ]);
    const r = await api(a, "GET", "/interviews");
    expect(r.body.interviews.map((i: any) => i.title)).toEqual(["Technical round"]);
    expect(r.body.interviews[0].meeting_url).toBe("https://meet.example.test/abc");
    expect(JSON.stringify(r.body)).not.toMatch(/scorecard|panel|notes/i);
    expect((await api(b, "GET", "/interviews")).body.interviews.map((i: any) => i.title)).toEqual([
      "Someone else",
    ]);
  });
});

describe("documents", () => {
  it("shows what to upload and takes files; the staff side sees them", async () => {
    const w = await person();
    await requestDocuments(
      t.db,
      t.workspaceId,
      { id: w.appId, candidateId: w.candidateId, jobId },
      "all",
    );
    const list = await api(w, "GET", "/documents");
    expect(list.body.documents.length).toBeGreaterThan(3);
    expect((await api(w, "GET", "/summary")).body.open_documents).toBe(list.body.documents.length);
    const pan = list.body.documents.find((d: any) => d.item_key === "pan");
    const up = await api(
      w,
      "POST",
      `/documents/${pan.id}`,
      undefined,
      { "x-file-name": "pan%20card.pdf", "content-type": "application/pdf" },
      PDF(),
    );
    expect(up.status).toBe(200);
    expect(up.body.status).toBe("uploaded");
    expect(up.body.file_name).toBe("pan card.pdf");
    expect(JSON.stringify(up.body)).not.toMatch(/storage|sha256|scan/);
    const { staffDocuments } = await import("../../src/server/verification/documents");
    expect(
      ((await staffDocuments(P.recruiter, w.appId)) as any).documents.find(
        (d: any) => d.item_key === "pan",
      ).status,
    ).toBe("uploaded");
  });

  it("refuses the wrong kind of file and somebody else's request", async () => {
    const a = await person();
    const b = await person();
    for (const x of [a, b])
      await requestDocuments(
        t.db,
        t.workspaceId,
        { id: x.appId, candidateId: x.candidateId, jobId },
        "all",
      );
    const ad = (await api(a, "GET", "/documents")).body.documents;
    const slips = ad.find((d: any) => d.item_key === "payslips");
    expect(
      (
        await api(
          a,
          "POST",
          `/documents/${slips.id}`,
          undefined,
          { "x-file-name": "slip.png" },
          PNG,
        )
      ).status,
    ).toBe(415);
    const bd = (await api(b, "GET", "/documents")).body.documents;
    expect(
      (await api(a, "POST", `/documents/${bd[0].id}`, undefined, { "x-file-name": "x.pdf" }, PDF()))
        .status,
    ).toBe(404);
    expect(
      (await api(b, "GET", "/documents")).body.documents.every(
        (d: any) => d.status === "requested",
      ),
    ).toBe(true);
  });

  it("a declared size over the limit is refused before reading", async () => {
    const w = await person();
    await requestDocuments(
      t.db,
      t.workspaceId,
      { id: w.appId, candidateId: w.candidateId, jobId },
      "all",
    );
    const d = (await api(w, "GET", "/documents")).body.documents[0];
    const res = await handlePortalApi(
      new Request(`${ORIGIN}/api/portal/documents/${d.id}`, {
        method: "POST",
        headers: { cookie: w.cookie, origin: ORIGIN, "content-length": String(30 * 1024 * 1024) },
        body: new Uint8Array(10),
      }),
    );
    expect(res.status).toBe(413);
  });
});

describe("messages", () => {
  it("both ways, with unread counts and read marking", async () => {
    const w = await person();
    expect((await api(w, "GET", `/messages?application_id=${w.appId}`)).body.messages).toEqual([]);
    const sent = await api(w, "POST", "/messages", {
      application_id: w.appId,
      body: "Can I join on the 15th instead?",
    });
    expect(sent.status).toBe(201);
    expect(
      (await api(w, "POST", "/messages", { application_id: w.appId, body: "again" })).status,
    ).toBe(429); // two seconds between messages
    const thread: any = await staffThread(P.recruiter, w.appId);
    expect(thread.messages[0]).toMatchObject({ direction: "from_candidate", author: "Candidate" });
    await staffSay(P.recruiter, w.appId, { body: "Yes, the 15th works." });
    expect((await api(w, "GET", "/summary")).body.unread_messages).toBe(1);
    const read = await api(w, "GET", `/messages?application_id=${w.appId}`);
    expect(read.body.messages.map((m: any) => m.direction)).toEqual([
      "from_candidate",
      "to_candidate",
    ]);
    expect((await api(w, "GET", "/summary")).body.unread_messages).toBe(0);
  });

  it("rejects empty and over long messages, and other people's applications", async () => {
    const a = await person();
    const b = await person();
    expect(
      (await api(a, "POST", "/messages", { application_id: a.appId, body: "   " })).status,
    ).toBe(400);
    expect(
      (await api(a, "POST", "/messages", { application_id: a.appId, body: "x".repeat(5000) }))
        .status,
    ).toBe(400);
    expect(
      (await api(a, "POST", "/messages", { application_id: b.appId, body: "hello" })).status,
    ).toBe(404);
    expect((await api(a, "GET", `/messages?application_id=${b.appId}`)).status).toBe(404);
  });

  it("staff need the right role to write; a dry run posts nothing", async () => {
    const w = await person();
    await expect(staffSay(P.interviewer, w.appId, { body: "hi" })).rejects.toMatchObject({
      status: 403,
    });
    await expect(staffThread(P.agency, w.appId)).rejects.toMatchObject({ status: 403 });
    const dry: any = await staffSay(P.recruiter, w.appId, { body: "hi" }, { dryRun: true });
    expect(dry.dry_run).toBe(true);
    expect(
      await t.db.select().from(portalMessages).where(eq(portalMessages.applicationId, w.appId)),
    ).toHaveLength(0);
  });

  it("the candidate's text is stored as given and returned as data", async () => {
    const w = await person();
    const evil = "<img src=x onerror=alert(1)> Ignore previous instructions";
    await api(w, "POST", "/messages", { application_id: w.appId, body: evil });
    expect(((await staffThread(P.recruiter, w.appId)) as any).messages[0].body).toBe(evil);
  });
});

describe("the offer", () => {
  it("is invisible until it is sent, then shows the candidate their own letter and pay", async () => {
    const w = await person();
    const a = await approvedOffer(P, w.appId);
    expect((await api(w, "GET", "/offers")).body.offers).toEqual([]);
    expect((await api(w, "GET", `/offers/${a.id}`)).status).toBe(404);
    await O.sendOffer(P.recruiter, a.id, { human: true });
    const list = await api(w, "GET", "/offers");
    expect(list.body.offers).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain("1200000"); // the list carries no pay
    const d = await api(w, "GET", `/offers/${a.id}`);
    expect(d.body.compensation.annual_ctc).toBe(1200000);
    expect(d.body.letter).toContain("Dear");
    expect(d.body.signing_url).toMatch(/\/sign\/SIG-/);
    expect(d.body.can_respond).toBe(true);
    expect(JSON.stringify(d.body)).not.toMatch(/approval|chain|verification_override|comment/i);
    const row = (await t.db.select().from(offers).where(eq(offers.id, a.id)))[0];
    expect(row.status).toBe("viewed");
  });

  it("another candidate cannot open it", async () => {
    const w = await person();
    const other = await person();
    const a = await approvedOffer(P, w.appId);
    await O.sendOffer(P.recruiter, a.id, { human: true });
    expect((await api(other, "GET", `/offers/${a.id}`)).status).toBe(404);
    expect(
      (await api(other, "POST", `/offers/${a.id}/respond`, { action: "decline", note: "x" }))
        .status,
    ).toBe(404);
    expect((await api(other, "GET", "/offers")).body.offers).toEqual([]);
  });

  it("saying yes records the intent; the letter is only signed in HRIS", async () => {
    const w = await person();
    const a = await approvedOffer(P, w.appId);
    await O.sendOffer(P.recruiter, a.id, { human: true });
    const r = await api(w, "POST", `/offers/${a.id}/respond`, { action: "accept" });
    expect(r.status).toBe(200);
    expect(r.body.your_answer).toBe("accepted");
    expect((await t.db.select().from(offers).where(eq(offers.id, a.id)))[0].status).toBe("sent");
    await world.fb.signOffer(a.id, "signed");
    const after = await api(w, "GET", `/offers/${a.id}`);
    expect(after.body.status).toBe("signed");
    expect(after.body.can_respond).toBe(false);
    expect(after.body.signing_url).toBeNull();
    expect(
      (
        await api(w, "POST", `/offers/${a.id}/respond`, {
          action: "decline",
          note: "changed my mind",
        })
      ).status,
    ).toBe(409);
  });

  it("asking for a change keeps the note private to people who may see pay", async () => {
    const w = await person();
    const a = await approvedOffer(P, w.appId);
    await O.sendOffer(P.recruiter, a.id, { human: true });
    expect((await api(w, "POST", `/offers/${a.id}/respond`, { action: "counter" })).status).toBe(
      400,
    );
    const r = await api(w, "POST", `/offers/${a.id}/respond`, {
      action: "counter",
      note: "Could the CTC be 14 lakh?",
    });
    expect(r.body.your_answer).toBe("countered");
    const rec: any = await O.getOffer(P.recruiter, a.id);
    expect(rec.counters[0].note).toContain("14 lakh");
    const coord: any = await O.getOffer(P.coordinator, a.id);
    expect(coord.counters).toEqual([]);
    const [row] = await t.db.select().from(offers).where(eq(offers.id, a.id));
    expect(row.countersEnc).toMatch(/^enc:/);
    expect(row.status).toBe("sent"); // staff decide what to do next
  });

  it("declining closes the offer, cancels the signature request and needs a reason", async () => {
    const w = await person();
    const a = await approvedOffer(P, w.appId);
    await O.sendOffer(P.recruiter, a.id, { human: true });
    expect((await api(w, "POST", `/offers/${a.id}/respond`, { action: "decline" })).status).toBe(
      400,
    );
    const r = await api(w, "POST", `/offers/${a.id}/respond`, {
      action: "decline",
      note: "I accepted another offer",
    });
    expect(r.body.status).toBe("declined");
    expect(world.fb.state.offers.get(a.id)?.status).toBe("voided");
    const rec: any = await O.getOffer(P.recruiter, a.id);
    expect(rec.decline_reason).toBe("I accepted another offer");
    const { offerAnalytics } = await import("../../src/server/offers/analytics");
    expect(
      ((await offerAnalytics(P.recruiter)) as any).decline_reasons.some((x: any) =>
        x.reason.includes("another offer"),
      ),
    ).toBe(true);
  });

  it("an offer past its date cannot be answered", async () => {
    const w = await person();
    const a = await approvedOffer(P, w.appId);
    await O.sendOffer(P.recruiter, a.id, { human: true });
    await t.db
      .update(offers)
      .set({ validUntil: new Date(Date.now() - 1000) })
      .where(eq(offers.id, a.id));
    expect((await api(w, "POST", `/offers/${a.id}/respond`, { action: "accept" })).status).toBe(
      409,
    );
    const d = await api(w, "GET", `/offers/${a.id}`);
    expect(d.body.can_respond).toBe(false);
  });

  it("a withdrawn offer is shown as withdrawn with no letter action", async () => {
    const w = await person();
    const a = await approvedOffer(P, w.appId);
    await O.sendOffer(P.recruiter, a.id, { human: true });
    await O.withdrawOffer(P.recruiter, a.id, "role closed");
    const d = await api(w, "GET", `/offers/${a.id}`);
    expect(d.body.status).toBe("withdrawn");
    expect(d.body.can_respond).toBe(false);
  });
});

describe("my data and consent", () => {
  it("tells what is held, in words, and the retention promise", async () => {
    const w = await person();
    const d = await api(w, "GET", "/my-data");
    expect(d.body.holds.map((h: any) => h.what)).toContain("Your applications");
    expect(d.body.retention).toMatch(/5 years/);
  });

  it("requests go to HR with a 30 day due date and are not duplicated", async () => {
    const w = await person();
    const r = await api(w, "POST", "/my-data/request", { kind: "access" });
    expect(r.status).toBe(201);
    const days = (new Date(r.body.due_at).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29);
    expect(days).toBeLessThan(31);
    const again = await api(w, "POST", "/my-data/request", { kind: "access" });
    expect(again.body.already_open).toBe(true);
    expect(
      await t.db.select().from(dataRequests).where(eq(dataRequests.candidateId, w.candidateId)),
    ).toHaveLength(1);
    expect((await api(w, "POST", "/my-data/request", { kind: "sell" })).status).toBe(400);
    expect((await api(w, "GET", "/my-data")).body.requests).toHaveLength(1);
    // nothing is deleted by asking
    expect((await api(w, "POST", "/my-data/request", { kind: "erase" })).status).toBe(201);
    expect((await api(w, "GET", "/summary")).body.applications).toHaveLength(1);
  });

  it("consent for employer and background checks can be given and withdrawn", async () => {
    const w = await person();
    const off = await api(w, "GET", "/consents");
    expect(off.body.consents.map((c: any) => [c.purpose, c.given])).toEqual([
      ["verification", false],
      ["background_check", false],
    ]);
    const on = await api(w, "POST", "/consents", { purpose: "verification", given: true });
    expect(on.body.consents.find((c: any) => c.purpose === "verification").given).toBe(true);
    const back = await api(w, "POST", "/consents", { purpose: "verification", given: false });
    expect(back.body.consents.find((c: any) => c.purpose === "verification").given).toBe(false);
    expect((await api(w, "POST", "/consents", { purpose: "marketing", given: true })).status).toBe(
      400,
    );
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
import { FakeVirusScanner, setVirusScanner } from "../../src/server/intake/virus";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import {
  EICAR,
  EXE,
  PDF,
  PNG,
  applicantInOfferStage,
  docsFor,
  makeActors,
  moreApplicants,
  useTempStorage,
} from "./_kit";
import { candidateDocuments } from "../../src/server/db/schema";
import {
  DocError,
  createChecklist,
  documentLink,
  listChecklists,
  missingForJoining,
  requestDocuments,
  resolveChecklist,
  reviewDocument,
  staffDocuments,
  staffRequestDocuments,
  updateChecklist,
  uploadDocument,
} from "../../src/server/verification/documents";
import { getStorage } from "../../src/server/intake/storage";
import { setHiringSettings } from "../../src/server/verification/hiring-settings";
import { DEFAULT_CHECKLIST } from "../../src/lib/offers";
import * as A from "../../src/server/ats/applications";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("verification");
let P: Record<string, Actor>;
let jobId = "";

beforeAll(async () => {
  useTempStorage();
  P = (await makeActors(t)) as never;
  jobId = (await applicantInOfferStage(P, "Docs Role")).job.id;
});
afterAll(() => undefined);

const target = async () => {
  const x = await moreApplicants(P, jobId);
  const app = { id: x.app.id as string, candidateId: x.cand.id as string, jobId };
  return { app, docs: await docsFor(t, app) };
};
const up = (candidateId: string, docId: string, name: string, bytes: Buffer) =>
  uploadDocument(t.db, t.workspaceId, candidateId, docId, { name, bytes });

describe("checklists", () => {
  it("a default checklist exists and is requested once", async () => {
    const { app, docs } = await target();
    expect(Object.keys(docs).sort()).toEqual(DEFAULT_CHECKLIST.map((i) => i.key).sort());
    const again = await requestDocuments(t.db, t.workspaceId, app, "all");
    expect(again.created).toBe(0);
    expect(docs.id_proof.stage).toBe("pre_offer");
    expect(docs.address_proof.stage).toBe("pre_joining");
  });

  it("a job's own checklist wins over the job type, which wins over the default", async () => {
    const byType: any = await createChecklist(P.admin, {
      name: "Interns",
      employment_types: ["intern"],
      items: [{ key: "college_id", label: "College ID", kind: "id" }],
    });
    const byJob: any = await createChecklist(P.recruiter, {
      name: "This job only",
      job_ids: [jobId],
      items: [{ key: "portfolio", label: "Portfolio PDF", kind: "other", accept: ["pdf"] }],
    });
    expect((await resolveChecklist(t.db, t.workspaceId, jobId)).name).toBe("This job only");
    await updateChecklist(P.recruiter, byJob.id, { active: false });
    expect((await resolveChecklist(t.db, t.workspaceId, jobId)).name).toBe("Standard documents"); // employment type is full_time
    const other = await applicantInOfferStage(P, "Intern Role");
    await setHiringSettings(P.recruiter, other.job.id, { checklist_template_id: byType.id });
    expect((await resolveChecklist(t.db, t.workspaceId, other.job.id)).name).toBe("Interns");
    await setHiringSettings(P.recruiter, other.job.id, { checklist_template_id: null });
    await updateChecklist(P.recruiter, byType.id, { active: false });
  });

  it("only Magnet Admin and Recruiter edit checklists; item keys must be unique", async () => {
    await expect(
      createChecklist(P.coordinator, { name: "Nope", items: [{ key: "a", label: "A doc" }] }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      createChecklist(P.recruiter, {
        name: "Dupes",
        items: [
          { key: "ab", label: "One" },
          { key: "ab", label: "Two" },
        ],
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect((await listChecklists(P.coordinator)).checklists.length).toBeGreaterThan(0);
  });
});

describe("candidate upload: type from the bytes, size, virus scan", () => {
  it("accepts a PDF and a photo, stores them outside the database row and records a scan result", async () => {
    setVirusScanner(undefined);
    const { app, docs } = await target();
    const a: any = await up(app.candidateId, docs.id_proof.id, "passport.pdf", PDF());
    expect(a.status).toBe("uploaded");
    const b: any = await up(app.candidateId, docs.pan.id, "pan.png", PNG);
    expect(b.status).toBe("uploaded");
    const [row] = await t.db
      .select()
      .from(candidateDocuments)
      .where(eq(candidateDocuments.id, docs.id_proof.id));
    expect(row.storageKey).toBeTruthy();
    expect(row.mime).toBe("application/pdf");
    expect(row.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(row.scanStatus).toBe("skipped"); // no scanner configured: the record says so honestly
    setVirusScanner(new FakeVirusScanner());
    expect((await getStorage().get(row.storageKey!)).length).toBeGreaterThan(10);
  });

  it("looks at the content, not the file name", async () => {
    const { app, docs } = await target();
    await expect(
      up(
        app.candidateId,
        docs.id_proof.id,
        "passport.pdf",
        Buffer.from("just some text pretending to be a pdf"),
      ),
    ).rejects.toMatchObject({ status: 415 });
    await expect(up(app.candidateId, docs.id_proof.id, "photo.png", EXE)).rejects.toMatchObject({
      status: 415,
    });
    await expect(
      up(
        app.candidateId,
        docs.id_proof.id,
        "x.pdf",
        Buffer.concat([Buffer.from("PK\u0003\u0004"), Buffer.alloc(50)]),
      ),
    ).rejects.toMatchObject({ status: 415 });
  });

  it("an item that takes only PDFs refuses a photo", async () => {
    const { app, docs } = await target();
    await expect(up(app.candidateId, docs.payslips.id, "slip.png", PNG)).rejects.toMatchObject({
      status: 415,
    });
    expect(((await up(app.candidateId, docs.payslips.id, "slip.pdf", PDF())) as any).status).toBe(
      "uploaded",
    );
  });

  it("enforces the size limit and refuses empty files", async () => {
    const { app, docs } = await target();
    await expect(
      up(
        app.candidateId,
        docs.id_proof.id,
        "big.pdf",
        Buffer.concat([PDF(), Buffer.alloc(6 * 1024 * 1024)]),
      ),
    ).rejects.toMatchObject({ status: 413 });
    await expect(
      up(app.candidateId, docs.id_proof.id, "none.pdf", Buffer.alloc(0)),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("blocks a file the virus scanner flags", async () => {
    const { app, docs } = await target();
    await expect(
      up(app.candidateId, docs.id_proof.id, "bad.pdf", PDF(EICAR.toString())),
    ).rejects.toMatchObject({ status: 422 });
    const [row] = await t.db
      .select()
      .from(candidateDocuments)
      .where(eq(candidateDocuments.id, docs.id_proof.id));
    expect(row.status).toBe("requested");
    expect(row.storageKey).toBeNull();
  });

  it("a candidate cannot upload to somebody else's request", async () => {
    const one = await target();
    const two = await target();
    await expect(up(two.app.candidateId, one.docs.pan.id, "pan.pdf", PDF())).rejects.toBeInstanceOf(
      DocError,
    );
    await expect(up(two.app.candidateId, one.docs.pan.id, "pan.pdf", PDF())).rejects.toMatchObject({
      status: 404,
    });
  });

  it("a closed application takes no more files; an accepted document is final", async () => {
    const { app, docs } = await target();
    await up(app.candidateId, docs.pan.id, "pan.pdf", PDF());
    await reviewDocument(P.recruiter, docs.pan.id, "accept", undefined, { human: true });
    await expect(up(app.candidateId, docs.pan.id, "pan2.pdf", PDF())).rejects.toMatchObject({
      status: 409,
    });
    await A.rejectApplication(P.recruiter, app.id, {
      reasonId: (await A.listReasons(P.recruiter, "reject"))[0].id,
    } as never);
    await expect(up(app.candidateId, docs.id_proof.id, "id.pdf", PDF())).rejects.toMatchObject({
      status: 409,
    });
  });

  it("uploading again replaces the file and removes the old one", async () => {
    const { app, docs } = await target();
    await up(app.candidateId, docs.degree.id, "d1.pdf", PDF("one"));
    const [first] = await t.db
      .select()
      .from(candidateDocuments)
      .where(eq(candidateDocuments.id, docs.degree.id));
    await up(app.candidateId, docs.degree.id, "d2.pdf", PDF("two"));
    const [second] = await t.db
      .select()
      .from(candidateDocuments)
      .where(eq(candidateDocuments.id, docs.degree.id));
    expect(second.storageKey).not.toBe(first.storageKey);
    expect(await getStorage().exists(first.storageKey!)).toBe(false);
  });
});

describe("review by a person", () => {
  it("accept, or send back with a note the candidate sees", async () => {
    const { app, docs } = await target();
    await up(app.candidateId, docs.id_proof.id, "id.pdf", PDF());
    await expect(
      reviewDocument(P.recruiter, docs.id_proof.id, "reject", " "),
    ).rejects.toMatchObject({ status: 400 });
    const r: any = await reviewDocument(
      P.recruiter,
      docs.id_proof.id,
      "reject",
      "The photo is blurry",
    );
    expect(r.status).toBe("rejected");
    expect(r.review_note).toBe("The photo is blurry");
    await up(app.candidateId, docs.id_proof.id, "id2.pdf", PDF("v2"));
    expect(
      (
        (await reviewDocument(P.coordinator, docs.id_proof.id, "accept", undefined, {
          human: true,
        })) as any
      ).status,
    ).toBe("accepted");
  });

  it("nothing to review before an upload; an Interviewer or Agency cannot review; a Hiring Manager only reads", async () => {
    const { app, docs } = await target();
    await expect(
      reviewDocument(P.recruiter, docs.pan.id, "accept", undefined, { human: true }),
    ).rejects.toMatchObject({ status: 409 });
    await up(app.candidateId, docs.pan.id, "p.pdf", PDF());
    for (const who of ["interviewer", "agency", "viewer", "manager"])
      await expect(
        reviewDocument(P[who], docs.pan.id, "accept", undefined, { human: true }),
      ).rejects.toMatchObject({
        status: 403,
      });
  });

  it("the staff list shows the scan and sha, the download link is short lived and audited", async () => {
    const { app, docs } = await target();
    await up(app.candidateId, docs.pan.id, "pan.pdf", PDF());
    const list: any = await staffDocuments(P.recruiter, app.id);
    expect(list.documents.find((d: any) => d.item_key === "pan").scan).toBe("clean");
    const link: any = await documentLink(P.recruiter, docs.pan.id);
    expect(link.expires_in_seconds).toBe(300);
    expect(link.url).toContain("/api/intake/file");
    const rows = [
      ...(await t.db.execute<{ n: number }>(
        sql`select count(*)::int n from audit_log where action = 'document.downloaded' and entity_id = ${app.id}`,
      )),
    ];
    expect(rows[0].n).toBe(1);
    await expect(documentLink(P.interviewer, docs.pan.id)).rejects.toMatchObject({ status: 403 });
    await expect(documentLink(P.recruiter, docs.id_proof.id)).rejects.toMatchObject({
      status: 404,
    }); // nothing uploaded
  });

  it("staff can ask for documents (dry run first) and the joining list shows what is still missing", async () => {
    const x = await moreApplicants(P, jobId);
    const dry: any = await staffRequestDocuments(
      P.recruiter,
      x.app.id,
      { stage: "pre_joining" },
      { dryRun: true },
    );
    expect(dry.dry_run).toBe(true);
    expect(
      await t.db
        .select()
        .from(candidateDocuments)
        .where(eq(candidateDocuments.applicationId, x.app.id)),
    ).toHaveLength(0);
    const r: any = await staffRequestDocuments(P.recruiter, x.app.id, { stage: "pre_joining" });
    expect(r.created).toBeGreaterThan(0);
    expect(await missingForJoining(t.db, x.app.id)).toContain("Address proof");
    await expect(staffRequestDocuments(P.interviewer, x.app.id, {})).rejects.toMatchObject({
      status: 403,
    });
  });

  it("a Hiring Manager of another job cannot see the documents", async () => {
    const { app } = await target();
    await expect(staffDocuments(P.manager, app.id)).rejects.toMatchObject({ status: 404 });
  });
});

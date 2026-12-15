/**
 * Public entry point of intake for other parts of Magnet (careers site, fast apply, forms, referral and agency portals, inbound API, e-mail).
 *
 *   const r = await submitApplication({ workspaceId, sourceKey: "careers_site", jobId, resume: { filename, bytes }, fields: {...}, consent: {...} });
 *
 * CONTRACT
 *  - Never throws for bad input from a candidate: it returns { ok: false, error } with a plain sentence. It throws only for programmer errors
 *    (unknown workspace) and infrastructure failures (database down).
 *  - The original file is stored first (and always kept), then the item is queued: the answer comes back in milliseconds with `status: "queued"`.
 *    Pass `processNow: true` to wait until the pipeline finished (tests, demos; careers sites should not wait).
 *  - `fields` are values a person typed in a form. They win over what is read from the resume. `coverNote` and `answers` are untrusted text:
 *    they are scanned for hidden instructions like the resume and stored on the application as given.
 *  - `consent` is required. `consent.given` must be true to save a person; the text version is stored with the consent record.
 *  - Duplicates: the same email (or phone / LinkedIn with a matching name) adds the application to the existing person; other probable
 *    duplicates open a review for a recruiter. The result says which happened (`duplicate: true`, `candidateId`).
 *  - `idempotencyKey` makes retries safe: the same key returns the first result instead of creating another application.
 *  - Files: up to MAGNET_INTAKE_MAX_FILE_MB (25), content type is detected from the bytes, a virus scan runs before parsing.
 */
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "../db/client";
import { intakeBatches, intakeItems } from "../db/schema";
import { enqueueItem, notifyIfComplete } from "./batches";
import { limits } from "./limits";
import { intakeActor, processItem, sha256 } from "./pipeline";
import { getStorage, newStorageKey } from "./storage";
import { sniff, RESUME_KINDS } from "./filetype";
import { createHash } from "node:crypto";

export interface SubmitApplicationInput {
  workspaceId: string;
  /** staff user id when a person submits for someone else (recruiter, agency); omit for the public site */
  submittedBy?: string | null;
  sourceKey?: string; // careers_site | referral | agency | linkedin | campus | job_board | manual ... (default careers_site)
  jobId?: string | null;
  poolId?: string | null;
  resume?: { filename: string; bytes: Uint8Array } | null;
  fields?: {
    fullName?: string;
    email?: string;
    phone?: string;
    city?: string;
    linkedin?: string;
    currentCompany?: string;
    currentTitle?: string;
    experienceYears?: number | string;
    noticePeriodDays?: number | string;
    currentCtc?: number | string;
    expectedCtc?: number | string;
  };
  coverNote?: string;
  answers?: { question: string; answer: string }[];
  consent: { given: boolean; channel: string; textVersion: string };
  trackedLinkId?: string | null;
  idempotencyKey?: string;
  processNow?: boolean;
  /**
   * Careers site extras kept with the item and applied after the application exists (src/server/careers/post-apply.ts):
   * attribution (channel, campaign, referrer, tracked link code), question ids of the answers, extra consents, job code.
   * Untrusted text: it is only ever matched, counted or stored, never sent to a model.
   */
  careers?: Record<string, unknown>;
}
export type SubmitApplicationResult =
  | {
      ok: true;
      batchId: string;
      itemId: string;
      status: string;
      candidateId: string | null;
      applicationId: string | null;
      duplicate: boolean;
      reason: string | null;
    }
  | { ok: false; error: string };

export async function submitApplication(
  input: SubmitApplicationInput,
): Promise<SubmitApplicationResult> {
  const db = getDb();
  const L = limits();
  if (!input.consent?.given)
    return { ok: false, error: "Consent is needed before we can save an application." };
  if (!input.resume && !(input.fields?.fullName && (input.fields.email || input.fields.phone)))
    return {
      ok: false,
      error: "Add a resume, or at least your name and an email or phone number.",
    };
  let bytes: Uint8Array | null = null;
  let kind = "";
  if (input.resume) {
    bytes = input.resume.bytes;
    if (!bytes.length) return { ok: false, error: "The file is empty." };
    if (bytes.length > L.maxFileBytes)
      return {
        ok: false,
        error: `The file is larger than ${(L.maxFileBytes / 1048576).toFixed(0)} MB.`,
      };
    kind = sniff(bytes).kind;
    if (!RESUME_KINDS.includes(kind as never))
      return {
        ok: false,
        error:
          "This file type is not supported. Please upload a PDF, Word document, picture or text file.",
      };
  }
  // one open batch per source, job and day keeps the batch list readable
  const day = new Date().toISOString().slice(0, 10);
  const sourceKey = input.sourceKey ?? "careers_site";
  const name = `${sourceKey.replace(/_/g, " ")} ${day}${input.jobId ? ` (${input.jobId.slice(-8)})` : ""}${input.submittedBy ? ` by ${input.submittedBy.slice(-8)}` : ""}`;
  const actor = await intakeActor(db, input.workspaceId, input.submittedBy ?? null, "apply");
  const batchKind = sourceKey === "careers_site" ? "careers" : "api";
  let [batch] = await db
    .select()
    .from(intakeBatches)
    .where(
      and(
        eq(intakeBatches.workspaceId, input.workspaceId),
        eq(intakeBatches.name, name),
        eq(intakeBatches.kind, batchKind),
      ),
    );
  if (!batch) {
    [batch] = await db
      .insert(intakeBatches)
      .values({
        workspaceId: input.workspaceId,
        name,
        kind: batchKind,
        jobId: input.jobId ?? null,
        poolId: input.poolId ?? null,
        sourceKey,
        options: {
          dryRun: false,
          consent: { channel: input.consent.channel, textVersion: input.consent.textVersion },
        },
        createdBy: input.submittedBy ?? null,
      })
      .returning();
  }
  const rowData = {
    ...(input.fields ?? {}),
    coverNote: input.coverNote,
    answers: input.answers,
    trackedLinkId: input.trackedLinkId ?? null,
    ...(input.careers ? { careers: input.careers } : {}),
  };
  const key = input.idempotencyKey
    ? createHash("sha256").update(input.idempotencyKey).digest("hex")
    : null;
  const hash = bytes
    ? sha256(bytes)
    : (key ?? createHash("sha256").update(JSON.stringify(rowData)).digest("hex"));
  const filename = input.resume
    ? input.resume.filename.replace(/[^\w.\- ()]/g, "_").slice(0, 200) || "resume"
    : `form-${hash.slice(0, 8)}`;
  if (key) {
    const [prev] = await db
      .select()
      .from(intakeItems)
      .where(
        and(
          eq(intakeItems.batchId, batch.id),
          eq(intakeItems.sha256, hash),
          eq(intakeItems.kind, input.resume ? "file" : "row"),
        ),
      );
    if (prev)
      return {
        ok: true,
        batchId: batch.id,
        itemId: prev.id,
        status: prev.status,
        candidateId: prev.candidateId,
        applicationId: prev.applicationId,
        duplicate: prev.status === "duplicate",
        reason: prev.reason,
      };
  }
  let storageKey: string | null = null;
  if (bytes) {
    storageKey = newStorageKey(input.workspaceId);
    await getStorage().put(storageKey, bytes, sniff(bytes).mime);
  }
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(intakeItems)
    .where(eq(intakeItems.batchId, batch.id));
  const [item] = await db
    .insert(intakeItems)
    .values({
      workspaceId: input.workspaceId,
      batchId: batch.id,
      seq: n + 1,
      kind: input.resume ? "file" : "row",
      filename,
      mime: bytes ? sniff(bytes).mime : null,
      sizeBytes: bytes?.length ?? null,
      sha256: hash,
      storageKey,
      status: "queued",
      rowData,
    })
    .onConflictDoNothing()
    .returning();
  if (!item) return { ok: false, error: "This application was already received." };
  void actor;
  if (input.processNow) {
    await processItem(db, item.id);
    await notifyIfComplete(db, item.id);
  } else await enqueueItem(item.id);
  const [fresh] = await db.select().from(intakeItems).where(eq(intakeItems.id, item.id));
  return {
    ok: true,
    batchId: batch.id,
    itemId: item.id,
    status: fresh.status,
    candidateId: fresh.candidateId,
    applicationId: fresh.applicationId,
    duplicate: fresh.status === "duplicate",
    reason: fresh.reason,
  };
}

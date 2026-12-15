/**
 * Document checklist (plan 7.17): per job (or job type) the list of documents a candidate must provide, collected in the candidate portal,
 * checked by file type from the bytes (not the name), size and virus scan, then accepted or sent back by a person.
 * Files go to the storage adapter under a server chosen key; downloads are short-lived signed links and every one is audited.
 */
import { parseIn } from "../offers/parse";
import { createHash } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { applications, candidateDocuments, checklistTemplates, jobs } from "../db/schema";
import { E, audit, fire, need, patchOf, uuidOr404, type Actor } from "../ats/ctx";
import { applicationScope } from "../ats/access";
import { writeAudit } from "../services/audit";
import { getStorage, newStorageKey } from "../intake/storage";
import { sniff } from "../intake/filetype";
import { getVirusScanner } from "../intake/virus";
import { DEFAULT_CHECKLIST, DOC_KINDS, type ChecklistItem } from "@/lib/offers";
import { hiringSettingsFor } from "./gate";

export const ItemSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
  label: z.string().trim().min(2).max(120),
  kind: z.enum(DOC_KINDS).default("other"),
  required: z.boolean().default(true),
  stage: z.enum(["pre_offer", "pre_joining"]).default("pre_offer"),
  accept: z
    .array(z.enum(["pdf", "image"]))
    .min(1)
    .default(["pdf", "image"]),
  max_mb: z.number().int().min(1).max(20).default(10),
});

export const ChecklistInput = z.object({
  name: z.string().trim().min(2).max(80),
  employment_types: z.array(z.enum(["full_time", "intern", "contract"])).default([]),
  job_ids: z.array(z.string().uuid()).max(100).default([]),
  items: z
    .array(ItemSchema)
    .min(1)
    .max(30)
    .refine((a) => new Set(a.map((i) => i.key)).size === a.length, "Each item needs its own key"),
  is_default: z.boolean().default(false),
  active: z.boolean().default(true),
});
export const ChecklistPatch = patchOf(ChecklistInput);

type TplRow = typeof checklistTemplates.$inferSelect;
const tplView = (t: TplRow) => ({
  id: t.id,
  name: t.name,
  employment_types: t.employmentTypes as string[],
  job_ids: t.jobIds as string[],
  items: t.items as ChecklistItem[],
  is_default: t.isDefault,
  active: t.active,
});

async function ensureDefaultChecklist(db: Db, workspaceId: string) {
  const [d] = await db
    .select()
    .from(checklistTemplates)
    .where(
      and(eq(checklistTemplates.workspaceId, workspaceId), eq(checklistTemplates.isDefault, true)),
    );
  if (d) return d;
  await db
    .insert(checklistTemplates)
    .values({ workspaceId, name: "Standard documents", items: DEFAULT_CHECKLIST, isDefault: true })
    .onConflictDoNothing();
  const [again] = await db
    .select()
    .from(checklistTemplates)
    .where(
      and(
        eq(checklistTemplates.workspaceId, workspaceId),
        eq(checklistTemplates.name, "Standard documents"),
      ),
    );
  return again;
}

export async function listChecklists(actor: Actor) {
  need(actor, "verification.view");
  await ensureDefaultChecklist(actor.db, actor.workspaceId);
  const rows = await actor.db
    .select()
    .from(checklistTemplates)
    .where(eq(checklistTemplates.workspaceId, actor.workspaceId))
    .orderBy(asc(checklistTemplates.name));
  return { checklists: rows.map(tplView) };
}

export async function createChecklist(
  actor: Actor,
  input: z.input<typeof ChecklistInput>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "checklists.manage");
  const c = parseIn(ChecklistInput, input);
  if (opts.dryRun)
    return {
      dry_run: true,
      would: `Create the checklist "${c.name}" with ${c.items.length} documents`,
    };
  const row = await actor.db.transaction(async (tx) => {
    if (c.is_default)
      await tx
        .update(checklistTemplates)
        .set({ isDefault: false })
        .where(eq(checklistTemplates.workspaceId, actor.workspaceId));
    const [r] = await tx
      .insert(checklistTemplates)
      .values({
        workspaceId: actor.workspaceId,
        name: c.name,
        employmentTypes: c.employment_types,
        jobIds: c.job_ids,
        items: c.items,
        isDefault: c.is_default,
        active: c.active,
      })
      .returning();
    return r;
  });
  await audit(actor, "checklist.created", "checklist", row.id, undefined, { name: row.name });
  return tplView(row);
}

export async function updateChecklist(
  actor: Actor,
  id: string,
  patch: z.input<typeof ChecklistPatch>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "checklists.manage");
  const p = parseIn(ChecklistPatch, patch);
  const [cur] = await actor.db
    .select()
    .from(checklistTemplates)
    .where(
      and(
        eq(checklistTemplates.id, uuidOr404(id, "checklist")),
        eq(checklistTemplates.workspaceId, actor.workspaceId),
      ),
    );
  if (!cur) throw E.notFound("No such checklist");
  if (opts.dryRun)
    return { dry_run: true, would: `Change the checklist "${cur.name}"`, changes: Object.keys(p) };
  const set: Partial<TplRow> = {};
  if (p.name !== undefined) set.name = p.name;
  if (p.employment_types !== undefined) set.employmentTypes = p.employment_types;
  if (p.job_ids !== undefined) set.jobIds = p.job_ids;
  if (p.items !== undefined) set.items = p.items;
  if (p.active !== undefined) set.active = p.active;
  const row = await actor.db.transaction(async (tx) => {
    if (p.is_default === true) {
      await tx
        .update(checklistTemplates)
        .set({ isDefault: false })
        .where(eq(checklistTemplates.workspaceId, actor.workspaceId));
      set.isDefault = true;
    }
    const [r] = await tx
      .update(checklistTemplates)
      .set(set)
      .where(eq(checklistTemplates.id, cur.id))
      .returning();
    return r;
  });
  await audit(
    actor,
    "checklist.updated",
    "checklist",
    cur.id,
    { name: cur.name },
    { changed: Object.keys(p) },
  );
  return tplView(row);
}

/** Job specific checklist, else one for the job's employment type, else the default. */
export async function resolveChecklist(
  db: Db,
  workspaceId: string,
  jobId: string,
): Promise<{ id: string | null; name: string; items: ChecklistItem[] }> {
  const [job] = await db
    .select({ employmentType: jobs.employmentType })
    .from(jobs)
    .where(eq(jobs.id, jobId));
  const hs = await hiringSettingsFor(db, jobId);
  const all = (
    await db
      .select()
      .from(checklistTemplates)
      .where(
        and(eq(checklistTemplates.workspaceId, workspaceId), eq(checklistTemplates.active, true)),
      )
  ).map((t) => t);
  const pick =
    (hs?.checklistTemplateId ? all.find((t) => t.id === hs.checklistTemplateId) : undefined) ??
    all.find((t) => (t.jobIds as string[]).includes(jobId)) ??
    all.find((t) => (t.employmentTypes as string[]).includes(job?.employmentType ?? "")) ??
    all.find((t) => t.isDefault) ??
    (await ensureDefaultChecklist(db, workspaceId));
  return {
    id: pick.id,
    name: pick.name,
    items: (pick.items as ChecklistItem[]) ?? DEFAULT_CHECKLIST,
  };
}

type DocRow = typeof candidateDocuments.$inferSelect;

/** Creates the request rows (idempotent: an item already requested is left as it is). */
export async function requestDocuments(
  db: Db,
  workspaceId: string,
  app: { id: string; candidateId: string; jobId: string },
  stage: "pre_offer" | "pre_joining" | "all" = "all",
) {
  const list = await resolveChecklist(db, workspaceId, app.jobId);
  const items = list.items.filter((i) => stage === "all" || i.stage === stage);
  let created = 0;
  for (const i of items) {
    const r = await db
      .insert(candidateDocuments)
      .values({
        workspaceId,
        applicationId: app.id,
        candidateId: app.candidateId,
        itemKey: i.key,
        label: i.label,
        kind: i.kind,
        required: i.required,
        stage: i.stage,
        accept: i.accept,
        maxMb: i.max_mb,
      })
      .onConflictDoNothing()
      .returning({ id: candidateDocuments.id });
    created += r.length;
  }
  return { created, checklist: list.name, items: items.length };
}

/** Called when the letter is signed: the pre-joining documents are requested. */
export const requestPreJoining = (
  db: Db,
  workspaceId: string,
  app: { id: string; candidateId: string; jobId: string },
) => requestDocuments(db, workspaceId, app, "pre_joining");

const view = (d: DocRow, staff: boolean) => ({
  id: d.id,
  item_key: d.itemKey,
  label: d.label,
  kind: d.kind,
  required: d.required,
  stage: d.stage,
  accept: d.accept as string[],
  max_mb: d.maxMb,
  status: d.status,
  file_name: d.originalName,
  size_bytes: d.sizeBytes,
  uploaded_at: d.uploadedAt?.toISOString() ?? null,
  review_note: d.status === "rejected" ? d.reviewNote : null,
  ...(staff
    ? {
        reviewed_at: d.reviewedAt?.toISOString() ?? null,
        scan: d.scanStatus,
        source: d.source,
        sha256: d.sha256,
      }
    : {}),
});
export { view as documentView };

async function appForStaff(actor: Actor, applicationId: string) {
  const [a] = await actor.db
    .select({
      id: applications.id,
      candidateId: applications.candidateId,
      jobId: applications.jobId,
    })
    .from(applications)
    .where(
      and(
        eq(applications.id, uuidOr404(applicationId, "application")),
        eq(applications.workspaceId, actor.workspaceId),
        applicationScope(actor, "applications"),
      ),
    );
  if (!a) throw E.notFound("No such application");
  return a;
}

export async function staffDocuments(actor: Actor, applicationId: string) {
  need(actor, "verification.view");
  const a = await appForStaff(actor, applicationId);
  const rows = await actor.db
    .select()
    .from(candidateDocuments)
    .where(eq(candidateDocuments.applicationId, a.id))
    .orderBy(asc(candidateDocuments.createdAt));
  return { documents: rows.map((d) => view(d, true)) };
}

export async function staffRequestDocuments(
  actor: Actor,
  applicationId: string,
  input: { stage?: "pre_offer" | "pre_joining" | "all" },
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "verification.manage");
  const a = await appForStaff(actor, applicationId);
  const list = await resolveChecklist(actor.db, actor.workspaceId, a.jobId);
  if (opts.dryRun)
    return {
      dry_run: true,
      would: `Ask the candidate for ${list.items.length} documents from "${list.name}"`,
      items: list.items.map((i) => i.label),
    };
  const r = await requestDocuments(actor.db, actor.workspaceId, a, input.stage ?? "all");
  await audit(actor, "documents.requested", "application", a.id, undefined, {
    checklist: r.checklist,
    created: r.created,
  });
  return r;
}

// ---- upload (candidate) ---------------------------------------------------------------------------------------------------------------

export class DocError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The candidate uploads a file for a requested item. The content decides the type, never the file name. */
export async function uploadDocument(
  db: Db,
  workspaceId: string,
  candidateId: string,
  docId: string,
  file: { name: string; bytes: Buffer },
) {
  const [d] = await db
    .select()
    .from(candidateDocuments)
    .where(
      and(
        eq(candidateDocuments.id, docId),
        eq(candidateDocuments.candidateId, candidateId),
        eq(candidateDocuments.workspaceId, workspaceId),
      ),
    );
  if (!d) throw new DocError(404, "We could not find that document request");
  if (d.status === "accepted") throw new DocError(409, "This document was already accepted");
  const [app] = await db
    .select({ status: applications.status })
    .from(applications)
    .where(eq(applications.id, d.applicationId));
  if (!app || app.status === "rejected" || app.status === "withdrawn")
    throw new DocError(409, "This application is closed");
  if (!file.bytes.length) throw new DocError(400, "The file is empty");
  if (file.bytes.length > d.maxMb * 1024 * 1024)
    throw new DocError(413, `The file is too large (limit ${d.maxMb} MB)`);
  const sn = sniff(file.bytes);
  const allowed = new Set<string>(d.accept as string[]);
  if (!allowed.has(sn.kind))
    throw new DocError(
      415,
      `This kind of file is not allowed here. Use ${[...allowed].map((x) => (x === "pdf" ? "a PDF" : "a photo or scan")).join(" or ")}.`,
    );
  const verdict = await getVirusScanner().scan(file.bytes, file.name);
  if (verdict.status === "infected")
    throw new DocError(422, "This file was blocked by the virus scanner");
  const key = newStorageKey(workspaceId);
  await getStorage().put(key, file.bytes, sn.mime);
  const name = file.name.replace(/[^\w.\- ]+/g, "_").slice(0, 120) || `document.${sn.ext}`;
  const [row] = await db
    .update(candidateDocuments)
    .set({
      status: "uploaded",
      storageKey: key,
      originalName: name,
      mime: sn.mime,
      sizeBytes: file.bytes.length,
      sha256: createHash("sha256").update(file.bytes).digest("hex"),
      scanStatus: verdict.status,
      source: "candidate",
      uploadedAt: new Date(),
      reviewNote: null,
    })
    .where(eq(candidateDocuments.id, d.id))
    .returning();
  if (d.storageKey && d.storageKey !== key)
    await getStorage()
      .delete(d.storageKey)
      .catch(() => undefined);
  const sys = { db, workspaceId } as Actor;
  await fire(sys, "verification.document_received", {
    application_id: d.applicationId,
    candidate_id: d.candidateId,
    item_key: d.itemKey,
  });
  await writeAudit(db, {
    workspaceId,
    actorLabel: "candidate (portal)",
    action: "document.uploaded",
    entityType: "application",
    entityId: d.applicationId,
    after: { item_key: d.itemKey, scan: verdict.status },
  });
  return view(row, false);
}

export async function reviewDocument(
  actor: Actor,
  docId: string,
  decision: "accept" | "reject",
  note: string | undefined,
  opts: { dryRun?: boolean; human?: boolean } = {},
) {
  need(actor, "verification.manage");
  // accepting a document is a person reading it: an API key or agent can send a file back, but never accept one
  if (decision === "accept" && !opts.human && !opts.dryRun)
    throw E.forbidden(
      "Accepting a document needs a person in the Magnet web app. An API key or agent can send one back with a note.",
    );
  const [d] = await actor.db
    .select()
    .from(candidateDocuments)
    .where(
      and(
        eq(candidateDocuments.id, uuidOr404(docId, "document")),
        eq(candidateDocuments.workspaceId, actor.workspaceId),
      ),
    );
  if (!d) throw E.notFound("No such document");
  await appForStaff(actor, d.applicationId);
  if (d.status !== "uploaded" && d.status !== "rejected" && d.status !== "accepted")
    throw E.conflict("Nothing has been uploaded for this item yet");
  if (decision === "reject" && !note?.trim())
    throw E.invalid("Tell the candidate what is wrong with the file");
  // fail closed: only a file the scanner called clean is accepted. "skipped" and "error" wait for a rescan (the timer, every 10 minutes).
  if (decision === "accept" && d.scanStatus !== "clean")
    throw E.conflict(
      d.scanStatus === "infected"
        ? "The virus scanner blocked this file."
        : "This file has not been virus scanned yet (the scanner was off or unreachable). It is scanned again automatically; try again in a few minutes.",
    );
  if (opts.dryRun)
    return {
      dry_run: true,
      requires_web_session: decision === "accept" && !opts.human,
      would: `${decision === "accept" ? "Accept" : "Send back"} ${d.label}`,
    };
  const [row] = await actor.db
    .update(candidateDocuments)
    .set({
      status: decision === "accept" ? "accepted" : "rejected",
      reviewedBy: actor.userId,
      reviewedAt: new Date(),
      reviewNote: note?.trim() || null,
    })
    .where(eq(candidateDocuments.id, d.id))
    .returning();
  await audit(
    actor,
    `document.${decision === "accept" ? "accepted" : "rejected"}`,
    "application",
    d.applicationId,
    { status: d.status },
    { item_key: d.itemKey, status: row.status },
  );
  await fire(actor, "verification.document_reviewed", {
    application_id: d.applicationId,
    candidate_id: d.candidateId,
    item_key: d.itemKey,
    status: row.status,
  });
  return view(row, true);
}

/** A short-lived link to the file. Reading a candidate's document is audited. */
export async function documentLink(actor: Actor, docId: string) {
  need(actor, "verification.view");
  const [d] = await actor.db
    .select()
    .from(candidateDocuments)
    .where(
      and(
        eq(candidateDocuments.id, uuidOr404(docId, "document")),
        eq(candidateDocuments.workspaceId, actor.workspaceId),
      ),
    );
  if (!d || !d.storageKey) throw E.notFound("No file uploaded for this item");
  await appForStaff(actor, d.applicationId);
  await audit(actor, "document.downloaded", "application", d.applicationId, undefined, {
    item_key: d.itemKey,
  });
  const url = await getStorage().presignGet(d.storageKey, {
    expiresInSeconds: 300,
    filename: d.originalName ?? undefined,
    contentType: d.mime ?? undefined,
  });
  return { url, expires_in_seconds: 300, file_name: d.originalName };
}

export const acceptedDocuments = (db: Db, applicationId: string) =>
  db
    .select()
    .from(candidateDocuments)
    .where(
      and(
        eq(candidateDocuments.applicationId, applicationId),
        eq(candidateDocuments.status, "accepted"),
        eq(candidateDocuments.scanStatus, "clean"),
      ),
    );

/** Labels of required pre-joining documents that are not accepted yet. */
export async function missingForJoining(db: Db, applicationId: string): Promise<string[]> {
  const rows = await db
    .select()
    .from(candidateDocuments)
    .where(
      and(
        eq(candidateDocuments.applicationId, applicationId),
        eq(candidateDocuments.stage, "pre_joining"),
        eq(candidateDocuments.required, true),
      ),
    );
  return rows
    .filter((r) => r.status !== "accepted" || r.scanStatus !== "clean")
    .map((r) => (r.status === "accepted" ? `${r.label} (not virus scanned yet)` : r.label));
}

/**
 * Timer: files whose scan was "skipped" or "error" (scanner off or unreachable at upload) are scanned again. A clean answer lets a person
 * accept them; an infected one removes the file and sends the item back to the candidate.
 */
export async function rescanDocuments(db: Db, workspaceId: string, limit = 50) {
  const rows = await db
    .select()
    .from(candidateDocuments)
    .where(
      and(
        eq(candidateDocuments.workspaceId, workspaceId),
        inArray(candidateDocuments.scanStatus, ["skipped", "error"]),
      ),
    )
    .limit(limit);
  const out = { checked: 0, clean: 0, infected: 0, still_unscanned: 0 };
  for (const d of rows) {
    if (!d.storageKey) continue;
    out.checked++;
    try {
      const bytes = await getStorage().get(d.storageKey);
      const verdict = await getVirusScanner().scan(bytes, d.originalName ?? "document");
      if (verdict.status === "clean" || verdict.status === "infected") {
        const infected = verdict.status === "infected";
        await db
          .update(candidateDocuments)
          .set(
            infected
              ? {
                  scanStatus: "infected",
                  status: "rejected",
                  storageKey: null,
                  reviewNote: "The virus scanner blocked this file. Please upload a different one.",
                }
              : { scanStatus: "clean" },
          )
          .where(eq(candidateDocuments.id, d.id));
        if (infected)
          await getStorage()
            .delete(d.storageKey)
            .catch(() => undefined);
        await writeAudit(db, {
          workspaceId,
          actorLabel: "timer",
          action: "document.rescanned",
          entityType: "application",
          entityId: d.applicationId,
          after: { item_key: d.itemKey, scan: verdict.status },
        });
        out[infected ? "infected" : "clean"]++;
      } else out.still_unscanned++;
    } catch {
      out.still_unscanned++;
    }
  }
  return out;
}

export async function candidateDocumentList(db: Db, workspaceId: string, candidateId: string) {
  const rows = await db
    .select()
    .from(candidateDocuments)
    .where(
      and(
        eq(candidateDocuments.candidateId, candidateId),
        eq(candidateDocuments.workspaceId, workspaceId),
      ),
    )
    .orderBy(asc(candidateDocuments.createdAt));
  return rows.map((d) => ({ ...view(d, false), application_id: d.applicationId }));
}

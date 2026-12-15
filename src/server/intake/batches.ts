/**
 * Intake batches: create, add files (single files or a ZIP), progress, retry, cancel. Service layer; REST, the web upload route and MCP are thin.
 * Resumable: a file already received for the batch (same name and content) is not stored twice, so a dropped connection or a second drop of
 * the same folder only sends what is missing.
 */
import { and, desc, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "../db/client";
import { intakeBatches, intakeItems, jobs, talentPools } from "../db/schema";
import { E, audit, has, need, uuidOr404, type Actor } from "../ats/ctx";
import { getJobQueue } from "../queue/service";
import { log } from "../log";
import { sniff } from "./filetype";
import { parseOrInvalid } from "./validate";
import { limits } from "./limits";
import { processItem, sha256 } from "./pipeline";
import { getStorage, newStorageKey } from "./storage";
import { expandZip, safeBaseName, ZipRejected } from "./zip";

const canIntake = (a: Actor) => has(a, "magnet_admin", "recruiter", "coordinator");
function guard(a: Actor) {
  if (!canIntake(a))
    throw E.forbidden("Only recruiters, coordinators and admins can upload resumes");
  need(a, "candidates.write");
}

export const BatchInput = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  kind: z
    .enum(["files", "zip", "spreadsheet", "api", "careers", "email", "other"])
    .default("files"),
  jobId: z.string().uuid().nullable().optional(),
  poolId: z.string().uuid().nullable().optional(),
  sourceKey: z.string().max(40).optional(),
  consentText: z.string().max(40).optional(),
});
export type BatchInput = z.input<typeof BatchInput>;

export async function createBatch(
  actor: Actor,
  raw: BatchInput,
  extra: { dryRun?: boolean; options?: Record<string, unknown> } = {},
) {
  guard(actor);
  const input = parseOrInvalid(BatchInput, raw);
  if (input.jobId) {
    const [j] = await actor.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.id, input.jobId), eq(jobs.workspaceId, actor.workspaceId)));
    if (!j) throw E.invalid("That job does not exist");
  }
  if (input.poolId) {
    const [p] = await actor.db
      .select({ id: talentPools.id })
      .from(talentPools)
      .where(and(eq(talentPools.id, input.poolId), eq(talentPools.workspaceId, actor.workspaceId)));
    if (!p) throw E.invalid("That talent pool does not exist");
  }
  const name = input.name ?? `Upload ${new Date().toISOString().slice(0, 16).replace("T", " ")}`;
  const [b] = await actor.db
    .insert(intakeBatches)
    .values({
      workspaceId: actor.workspaceId,
      name,
      kind: input.kind,
      jobId: input.jobId ?? null,
      poolId: input.poolId ?? null,
      sourceKey: input.sourceKey ?? null,
      options: {
        ...(extra.options ?? {}),
        dryRun: !!extra.dryRun,
        consent: { channel: "bulk_upload", textVersion: input.consentText ?? "staff-upload" },
      },
      createdBy: actor.userId,
    })
    .returning();
  await audit(actor, "intake.batch_created", "intake_batch", b.id, undefined, {
    name,
    kind: input.kind,
    job_id: input.jobId ?? null,
    pool_id: input.poolId ?? null,
  });
  return batchView(actor.db, b);
}

const ACTIVE = ["queued", "scanning", "parsing", "extracting"];
const FAILED = ["failed", "blocked"];

export interface Counts {
  total: number;
  in_progress: number;
  parsed: number;
  needs_review: number;
  duplicate: number;
  failed: number;
}
export async function countsOf(db: Db, batchId: string): Promise<Counts> {
  const rows = await db
    .select({ status: intakeItems.status, n: sql<number>`count(*)::int` })
    .from(intakeItems)
    .where(eq(intakeItems.batchId, batchId))
    .groupBy(intakeItems.status);
  const by = Object.fromEntries(rows.map((r) => [r.status, r.n]));
  const sum = (ks: string[]) => ks.reduce((s, k) => s + (by[k] ?? 0), 0);
  return {
    total: rows.reduce((s, r) => s + r.n, 0),
    in_progress: sum(ACTIVE),
    parsed: sum(["processed"]),
    needs_review: sum(["needs_review"]),
    duplicate: sum(["duplicate"]),
    failed: sum(FAILED),
  };
}

async function batchView(db: Db, b: typeof intakeBatches.$inferSelect) {
  const counts = await countsOf(db, b.id);
  let jobTitle: string | null = null;
  let poolName: string | null = null;
  if (b.jobId)
    jobTitle =
      (await db.select({ t: jobs.title }).from(jobs).where(eq(jobs.id, b.jobId)))[0]?.t ?? null;
  if (b.poolId)
    poolName =
      (
        await db
          .select({ n: talentPools.name })
          .from(talentPools)
          .where(eq(talentPools.id, b.poolId))
      )[0]?.n ?? null;
  return {
    id: b.id,
    name: b.name,
    kind: b.kind,
    status: b.status,
    job_id: b.jobId,
    job_title: jobTitle,
    pool_id: b.poolId,
    pool_name: poolName,
    dry_run: !!(b.options as { dryRun?: boolean })?.dryRun,
    counts,
    done: counts.in_progress === 0 && counts.total > 0,
    created_at: b.createdAt.toISOString(),
  };
}

async function loadBatch(actor: Actor, id: string) {
  const [b] = await actor.db
    .select()
    .from(intakeBatches)
    .where(
      and(
        eq(intakeBatches.id, uuidOr404(id, "batch")),
        eq(intakeBatches.workspaceId, actor.workspaceId),
      ),
    );
  if (!b) throw E.notFound("No such batch");
  if (
    !has(actor, "magnet_admin") &&
    b.createdBy &&
    b.createdBy !== actor.userId &&
    !has(actor, "recruiter", "coordinator")
  )
    throw E.forbidden();
  return b;
}

export async function getBatch(actor: Actor, id: string) {
  guard(actor);
  return batchView(actor.db, await loadBatch(actor, id));
}

export async function listBatches(actor: Actor, opts: { limit?: number; cursor?: string } = {}) {
  guard(actor);
  const limit = Math.min(opts.limit ?? 25, 100);
  const rows = await actor.db
    .select()
    .from(intakeBatches)
    .where(
      and(
        eq(intakeBatches.workspaceId, actor.workspaceId),
        opts.cursor ? lt(intakeBatches.createdAt, new Date(opts.cursor)) : sql`true`,
      ),
    )
    .orderBy(desc(intakeBatches.createdAt))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return {
    data: await Promise.all(page.map((b) => batchView(actor.db, b))),
    next_cursor: rows.length > limit ? page[page.length - 1].createdAt.toISOString() : null,
  };
}

export function itemView(i: typeof intakeItems.$inferSelect) {
  const p = i.profile as {
    fullName?: string | null;
    email?: string | null;
    phone?: string | null;
  } | null;
  return {
    id: i.id,
    batch_id: i.batchId,
    seq: i.seq,
    kind: i.kind,
    filename: i.filename,
    mime: i.mime,
    size_bytes: i.sizeBytes,
    status: i.status,
    reason: i.reason,
    attempts: i.attempts,
    candidate_id: i.candidateId,
    application_id: i.applicationId,
    duplicate_of_id: i.duplicateOfId,
    name: p?.fullName ?? null,
    quality: i.quality,
    security_flags: i.securityFlags,
    parser: (i.parseInfo as { parser?: string } | null)?.parser ?? null,
    updated_at: i.updatedAt.toISOString(),
  };
}

export async function listItems(
  actor: Actor,
  batchId: string,
  opts: { status?: string; limit?: number; cursor?: number } = {},
) {
  guard(actor);
  const b = await loadBatch(actor, batchId);
  const limit = Math.min(opts.limit ?? 200, 500);
  const status = opts.status;
  const cond =
    status === "in_progress"
      ? inArray(intakeItems.status, ACTIVE)
      : status === "failed"
        ? inArray(intakeItems.status, FAILED)
        : status === "parsed"
          ? eq(intakeItems.status, "processed")
          : status
            ? eq(intakeItems.status, status)
            : sql`true`;
  const rows = await actor.db
    .select()
    .from(intakeItems)
    .where(
      and(
        eq(intakeItems.batchId, b.id),
        cond,
        opts.cursor ? sql`${intakeItems.seq} > ${opts.cursor}` : sql`true`,
      ),
    )
    .orderBy(intakeItems.seq)
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return {
    data: page.map(itemView),
    next_cursor: rows.length > limit ? page[page.length - 1].seq : null,
  };
}

export interface IncomingFile {
  filename: string;
  bytes: Uint8Array;
}
export interface AddResult {
  received: number;
  already_received: number;
  rejected: { filename: string; reason: string }[];
  item_ids: string[];
}

/** Store the originals, create one item per file (ZIPs are opened), and queue them. */
export async function addFiles(
  actor: Actor,
  batchId: string,
  files: IncomingFile[],
): Promise<AddResult> {
  guard(actor);
  const b = await loadBatch(actor, batchId);
  if (b.status !== "open") throw E.conflict("This batch was cancelled");
  const L = limits();
  if (files.length > L.maxFilesPerRequest)
    throw E.invalid(
      `Send at most ${L.maxFilesPerRequest} files at a time (this request has ${files.length}).`,
    );
  const result: AddResult = { received: 0, already_received: 0, rejected: [], item_ids: [] };
  const flat: { name: string; bytes: Uint8Array; via?: string }[] = [];
  for (const f of files) {
    const base = safeBaseName(f.filename) ?? "file";
    if (!f.bytes.length) {
      result.rejected.push({ filename: base, reason: "The file is empty." });
      continue;
    }
    if (f.bytes.length > L.maxFileBytes) {
      result.rejected.push({
        filename: base,
        reason: `The file is larger than ${(L.maxFileBytes / 1048576).toFixed(0)} MB.`,
      });
      continue;
    }
    const sn = sniff(f.bytes);
    if (sn.kind === "zip") {
      try {
        for (const e of expandZip(f.bytes)) {
          if (e.skipped || !e.bytes)
            result.rejected.push({
              filename: `${base} > ${e.name}`,
              reason: e.skipped ?? "Could not be read.",
            });
          else flat.push({ name: e.name, bytes: e.bytes, via: base });
        }
      } catch (err) {
        if (err instanceof ZipRejected)
          result.rejected.push({ filename: base, reason: err.message });
        else
          result.rejected.push({
            filename: base,
            reason: "This ZIP file could not be opened. It may be damaged or password protected.",
          });
      }
    } else if (sn.kind === "xlsx" || (/\.(csv|xls)$/i.test(base) && sn.kind !== "pdf")) {
      result.rejected.push({
        filename: base,
        reason: "Spreadsheets are imported on the Import tab, not with resumes.",
      });
    } else flat.push({ name: base, bytes: f.bytes });
  }
  const [{ n: existing }] = await actor.db
    .select({ n: sql<number>`count(*)::int` })
    .from(intakeItems)
    .where(eq(intakeItems.batchId, b.id));
  if (existing + flat.length > L.maxFilesPerBatch)
    throw E.invalid(
      `A batch holds at most ${L.maxFilesPerBatch} files (this one has ${existing} and you are adding ${flat.length}). Start a new batch.`,
    );
  const storage = getStorage();
  let seq = existing;
  const newIds: string[] = [];
  for (const f of flat) {
    const hash = sha256(f.bytes);
    const sn = sniff(f.bytes);
    const key = newStorageKey(actor.workspaceId);
    await storage.put(key, f.bytes, sn.mime);
    const [row] = await actor.db
      .insert(intakeItems)
      .values({
        workspaceId: actor.workspaceId,
        batchId: b.id,
        seq: ++seq,
        kind: "file",
        filename: f.name,
        mime: sn.mime,
        sizeBytes: f.bytes.length,
        sha256: hash,
        storageKey: key,
        status: "queued",
      })
      .onConflictDoNothing()
      .returning({ id: intakeItems.id });
    if (!row) {
      await storage.delete(key).catch(() => undefined);
      result.already_received++;
      seq--;
      continue;
    }
    result.received++;
    newIds.push(row.id);
  }
  result.item_ids = newIds;
  await audit(actor, "intake.files_received", "intake_batch", b.id, undefined, {
    received: result.received,
    already: result.already_received,
    rejected: result.rejected.length,
  });
  for (const id of newIds) await enqueueItem(id);
  return result;
}

// ---- queue --------------------------------------------------------------------------------------------------------------------

let running = 0;
const waiting: (() => void)[] = [];
async function inlineSlot<T>(fn: () => Promise<T>): Promise<T> {
  const max = Number(process.env.MAGNET_INTAKE_INLINE_CONCURRENCY ?? 4);
  if (running >= max) await new Promise<void>((r) => waiting.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

/** Queue one item. MAGNET_INTAKE_INLINE=on runs it in this process (single-process demos); otherwise the worker picks it up. */
export async function enqueueItem(itemId: string): Promise<void> {
  if ((process.env.MAGNET_INTAKE_INLINE ?? "off").toLowerCase() === "on") {
    void inlineSlot(() =>
      processItem(getDb(), itemId).then(() => notifyIfComplete(getDb(), itemId)),
    ).catch((e) =>
      log.warn("inline intake failed", {
        itemId,
        error: e instanceof Error ? e.message : String(e),
      }),
    );
    return;
  }
  await getJobQueue().enqueue("intake.process_item", { itemId });
}

/** When the last item of a batch finishes, tell subscribers once. */
export async function notifyIfComplete(db: Db, itemId: string): Promise<void> {
  const [item] = await db
    .select({ batchId: intakeItems.batchId, workspaceId: intakeItems.workspaceId })
    .from(intakeItems)
    .where(eq(intakeItems.id, itemId));
  if (!item) return;
  const counts = await countsOf(db, item.batchId);
  if (counts.in_progress > 0) return;
  const claimed = await db
    .update(intakeBatches)
    .set({ options: sql`${intakeBatches.options} || '{"completed":true}'::jsonb` })
    .where(
      and(eq(intakeBatches.id, item.batchId), sql`not (${intakeBatches.options} ? 'completed')`),
    )
    .returning({ id: intakeBatches.id });
  if (!claimed.length) return;
  const { emit } = await import("../webhooks/outbound");
  await emit(db, item.workspaceId, "intake.batch_completed", {
    batch_id: item.batchId,
    ...counts,
  }).catch(() => undefined);
}

// ---- retry and cancel -----------------------------------------------------------------------------------------------------------

export async function retryItems(
  actor: Actor,
  batchId: string,
  opts: { itemIds?: string[]; dryRun?: boolean } = {},
) {
  guard(actor);
  const b = await loadBatch(actor, batchId);
  const rows = await actor.db
    .select()
    .from(intakeItems)
    .where(
      and(
        eq(intakeItems.batchId, b.id),
        inArray(intakeItems.status, FAILED),
        opts.itemIds?.length ? inArray(intakeItems.id, opts.itemIds) : sql`true`,
      ),
    );
  const retryable = rows.filter((r) => r.status === "failed" && (r.storageKey || r.kind === "row"));
  if (opts.dryRun)
    return {
      dry_run: true,
      would_retry: retryable.length,
      blocked_not_retried: rows.length - retryable.length,
    };
  if (retryable.length) {
    await actor.db
      .update(intakeItems)
      .set({ status: "queued", reason: null, finishedAt: null, updatedAt: new Date() })
      .where(
        inArray(
          intakeItems.id,
          retryable.map((r) => r.id),
        ),
      );
    await actor.db
      .update(intakeBatches)
      .set({ options: sql`${intakeBatches.options} - 'completed'` })
      .where(eq(intakeBatches.id, b.id));
    for (const r of retryable) await enqueueItem(r.id);
  }
  await audit(actor, "intake.retry", "intake_batch", b.id, undefined, {
    retried: retryable.length,
  });
  return {
    dry_run: false,
    retried: retryable.length,
    blocked_not_retried: rows.length - retryable.length,
  };
}

export async function cancelBatch(actor: Actor, batchId: string) {
  guard(actor);
  const b = await loadBatch(actor, batchId);
  await actor.db
    .update(intakeBatches)
    .set({ status: "cancelled" })
    .where(eq(intakeBatches.id, b.id));
  const r = await actor.db
    .update(intakeItems)
    .set({ status: "failed", reason: "The batch was cancelled", finishedAt: new Date() })
    .where(and(eq(intakeItems.batchId, b.id), eq(intakeItems.status, "queued")))
    .returning({ id: intakeItems.id });
  await audit(actor, "intake.cancelled", "intake_batch", b.id, undefined, {
    cancelled_items: r.length,
  });
  return { cancelled_items: r.length };
}

/** Snapshot for the live board: counts plus items changed since `since` (ISO). Used by the SSE route and the poll fallback. */
export async function progress(actor: Actor, batchId: string, since?: string) {
  const b = await loadBatch(actor, batchId);
  const counts = await countsOf(actor.db, b.id);
  const rows = await actor.db
    .select()
    .from(intakeItems)
    .where(
      and(
        eq(intakeItems.batchId, b.id),
        since ? gt(intakeItems.updatedAt, new Date(since)) : sql`true`,
      ),
    )
    .orderBy(intakeItems.updatedAt)
    .limit(300);
  return {
    counts,
    done: counts.in_progress === 0 && counts.total > 0,
    items: rows.map(itemView),
    as_of: rows.length
      ? rows[rows.length - 1].updatedAt.toISOString()
      : (since ?? new Date(0).toISOString()),
  };
}

/** Dry run of addFiles: what would be received, skipped as already received, or rejected, with nothing stored. */
export async function previewFiles(actor: Actor, batchId: string, files: IncomingFile[]) {
  guard(actor);
  const b = await loadBatch(actor, batchId);
  const L = limits();
  if (files.length > L.maxFilesPerRequest)
    throw E.invalid(
      `Send at most ${L.maxFilesPerRequest} files at a time (this request has ${files.length}).`,
    );
  const rejected: { filename: string; reason: string }[] = [];
  const ok: { name: string; hash: string; kind: string }[] = [];
  for (const f of files) {
    const base = safeBaseName(f.filename) ?? "file";
    if (!f.bytes.length) rejected.push({ filename: base, reason: "The file is empty." });
    else if (f.bytes.length > L.maxFileBytes)
      rejected.push({
        filename: base,
        reason: `The file is larger than ${(L.maxFileBytes / 1048576).toFixed(0)} MB.`,
      });
    else {
      const sn = sniff(f.bytes);
      if (sn.kind === "zip") {
        try {
          for (const e of expandZip(f.bytes)) {
            if (e.skipped || !e.bytes)
              rejected.push({
                filename: `${base} > ${e.name}`,
                reason: e.skipped ?? "Could not be read.",
              });
            else ok.push({ name: e.name, hash: sha256(e.bytes), kind: sniff(e.bytes).kind });
          }
        } catch (err) {
          rejected.push({
            filename: base,
            reason: err instanceof ZipRejected ? err.message : "This ZIP file could not be opened.",
          });
        }
      } else if (sn.kind === "xlsx" || /\.(csv|xls)$/i.test(base))
        rejected.push({
          filename: base,
          reason: "Spreadsheets are imported on the Import tab, not with resumes.",
        });
      else ok.push({ name: base, hash: sha256(f.bytes), kind: sn.kind });
    }
  }
  const have = ok.length
    ? await actor.db
        .select({ h: intakeItems.sha256, n: intakeItems.filename })
        .from(intakeItems)
        .where(
          and(
            eq(intakeItems.batchId, b.id),
            inArray(
              intakeItems.sha256,
              ok.map((o) => o.hash),
            ),
          ),
        )
    : [];
  const seen = new Set(have.map((h) => `${h.h}|${h.n}`));
  const already = ok.filter((o) => seen.has(`${o.hash}|${o.name}`));
  const unsupported = ok.filter(
    (o) => !["pdf", "docx", "odt", "doc", "rtf", "html", "eml", "txt", "image"].includes(o.kind),
  );
  return {
    dry_run: true,
    would_receive: ok.length - already.length,
    already_received: already.length,
    would_fail_later: unsupported.map((u) => ({
      filename: u.name,
      reason: "This file type is not supported",
    })),
    rejected,
  };
}

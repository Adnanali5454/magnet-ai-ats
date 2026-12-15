/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Phase 1 part B REST resources: bulk upload, batches and items, review, spreadsheet import, duplicates, merge and undo, manipulation flags,
 * and the single-application door for other systems. Thin: validation here, rules in src/server/intake. Docs: docs/INTAKE.md, docs/mcp-tools/intake.md.
 */
import { z } from "zod";
import { actorFromAuth } from "../ats/actor";
import { E, type Actor } from "../ats/ctx";
import * as B from "../intake/batches";
import * as D from "../intake/duplicates";
import * as F from "../intake/flags";
import { submitApplication } from "../intake/ingest";
import { limits } from "../intake/limits";
import * as M from "../intake/merge";
import * as RV from "../intake/review";
import * as S from "../intake/spreadsheet";
import { defineRoute, type RouteContext } from "./router";

const Obj = z.record(z.string(), z.unknown());
const via = (ctx: RouteContext<any, any>) => (ctx.auth.keyId === "session" ? "web" : "api");
const actor = (ctx: RouteContext<any, any>): Actor =>
  actorFromAuth(
    ctx.db,
    ctx.auth,
    via(ctx),
    ctx.request.headers.get("x-forwarded-for")?.split(",")[0]?.trim(),
  );
type Def = Parameters<typeof defineRoute>[0];
const r = (
  d: Omit<Def, "handler" | "response" | "tag"> & {
    response?: z.ZodType;
    handler: (a: Actor, ctx: RouteContext<any, any>) => Promise<any>;
  },
) =>
  defineRoute({
    ...d,
    tag: "Intake",
    response: d.response ?? Obj,
    async handler(ctx) {
      const out = await d.handler(actor(ctx), ctx);
      if (out && typeof out === "object" && "__page" in out)
        return { data: out.data, next_cursor: out.next_cursor };
      if (out && typeof out === "object" && "__created" in out)
        return { status: 201, data: out.data };
      return { data: out };
    },
  } as Def);
const created = (data: unknown) => ({ __created: true, data });
const pg = (x: { data: unknown[]; next_cursor: string | number | null }) => ({
  __page: true,
  data: x.data,
  next_cursor: x.next_cursor == null ? null : String(x.next_cursor),
});

const b64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const FileJson = z.object({
  filename: z.string().min(1).max(255),
  content_base64: z.string().min(4),
});

// ---- batches --------------------------------------------------------------------------------------------------------------------

r({
  method: "POST",
  path: "/intake/batches",
  operationId: "createIntakeBatch",
  summary: "Start a bulk upload batch (map it to a job or a talent pool)",
  scope: "write",
  body: z.object({
    name: z.string().max(120).optional(),
    job_id: z.string().uuid().nullable().optional(),
    pool_id: z.string().uuid().nullable().optional(),
    source_key: z.string().max(40).optional(),
    dry_run: z.boolean().optional(),
  }),
  handler: async (a, c) =>
    created(
      await B.createBatch(
        a,
        {
          name: c.body.name,
          jobId: c.body.job_id,
          poolId: c.body.pool_id,
          sourceKey: c.body.source_key,
        },
        { dryRun: c.body.dry_run },
      ),
    ),
});
r({
  method: "GET",
  path: "/intake/batches",
  operationId: "listIntakeBatches",
  summary: "Recent upload batches with their counts",
  scope: "read",
  list: true,
  query: z.object({
    limit: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().optional(),
  }),
  handler: async (a, c) =>
    pg(await B.listBatches(a, { limit: c.query.limit, cursor: c.query.cursor })),
});
r({
  method: "GET",
  path: "/intake/batches/{id}",
  operationId: "getIntakeBatch",
  summary: "One batch with live counts",
  scope: "read",
  handler: (a, c) => B.getBatch(a, c.params.id),
});
r({
  method: "GET",
  path: "/intake/batches/{id}/items",
  operationId: "listIntakeItems",
  summary:
    "Files of a batch with status and the reason when failed (status: in_progress, parsed, needs_review, duplicate, failed)",
  scope: "read",
  list: true,
  query: z.object({
    status: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(500).default(200),
    cursor: z.coerce.number().int().optional(),
  }),
  handler: async (a, c) =>
    pg(
      await B.listItems(a, c.params.id, {
        status: c.query.status,
        limit: c.query.limit,
        cursor: c.query.cursor,
      }),
    ),
});
r({
  method: "GET",
  path: "/intake/batches/{id}/progress",
  operationId: "intakeBatchProgress",
  summary: "Counts plus items changed since `since` (the poll twin of the live event stream)",
  scope: "read",
  query: z.object({ since: z.string().optional() }),
  handler: (a, c) => B.progress(a, c.params.id, c.query.since),
});
r({
  method: "POST",
  path: "/intake/batches/{id}/files",
  operationId: "uploadIntakeFilesJson",
  summary:
    "Add resume files (base64) or a ZIP to a batch. Up to 50 files per request; use the multipart door for the browser",
  scope: "write",
  body: z.object({ files: z.array(FileJson).min(1).max(50) }),
  handler: async (a, c) =>
    B.addFiles(
      a,
      c.params.id,
      c.body.files.map((f: any) => ({ filename: f.filename, bytes: b64(f.content_base64) })),
    ),
});
r({
  method: "POST",
  path: "/intake/batches/{id}/upload",
  operationId: "uploadIntakeFilesMultipart",
  summary:
    "Add resume files or a ZIP as multipart/form-data (field name: files). Resumable: files already received are skipped",
  scope: "write",
  handler: async (a, c) => {
    const L = limits();
    const len = Number(c.request.headers.get("content-length") ?? 0);
    if (len > L.maxRequestBytes)
      throw E.invalid(
        `This upload is ${(len / 1048576).toFixed(0)} MB. Send at most ${(L.maxRequestBytes / 1048576).toFixed(0)} MB per request (the page sends smaller groups for you).`,
      );
    let form: FormData;
    try {
      form = await c.request.formData();
    } catch {
      throw E.invalid("Send the files as multipart/form-data with the field name files");
    }
    const files: B.IncomingFile[] = [];
    for (const v of form.getAll("files")) {
      if (typeof v === "string") continue;
      files.push({
        filename: (v as File).name,
        bytes: new Uint8Array(await (v as File).arrayBuffer()),
      });
    }
    if (!files.length) throw E.invalid("No files found in the request");
    return B.addFiles(a, c.params.id, files);
  },
});
r({
  method: "POST",
  path: "/intake/batches/{id}/retry",
  operationId: "retryIntakeItems",
  summary: "Retry failed items (not blocked or cancelled ones)",
  scope: "write",
  body: z.object({
    item_ids: z.array(z.string().uuid()).max(500).optional(),
    dry_run: z.boolean().optional(),
  }),
  handler: (a, c) =>
    B.retryItems(a, c.params.id, { itemIds: c.body.item_ids, dryRun: c.body.dry_run }),
});
r({
  method: "POST",
  path: "/intake/batches/{id}/cancel",
  operationId: "cancelIntakeBatch",
  summary: "Stop a batch: waiting items fail with a clear reason",
  scope: "write",
  body: z.object({}),
  handler: (a, c) => B.cancelBatch(a, c.params.id),
});

// ---- review and quality ----------------------------------------------------------------------------------------------------------

r({
  method: "GET",
  path: "/intake/review",
  operationId: "intakeReviewQueue",
  summary: "People whose parsed fields need a look (lowest quality first)",
  scope: "read",
  query: z.object({
    batch_id: z.string().uuid().optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  }),
  handler: async (a, c) => ({
    items: await RV.reviewQueue(a, { batchId: c.query.batch_id, limit: c.query.limit }),
  }),
});
r({
  method: "GET",
  path: "/intake/items/{id}",
  operationId: "getIntakeItem",
  summary:
    "One item: parsed profile, fields to check, flags, parse details, text and a short-lived file link",
  scope: "read",
  handler: (a, c) => RV.getReviewItem(a, c.params.id),
});
r({
  method: "PATCH",
  path: "/intake/items/{id}",
  operationId: "editIntakeItem",
  summary:
    "Fix parsed fields. Edited fields get full confidence; if the person was not saved yet they are saved now",
  scope: "write",
  body: z.object({ dry_run: z.boolean().optional() }).passthrough(),
  handler: (a, c) => {
    const { dry_run, ...edit } = c.body as Record<string, unknown>;
    return RV.editItem(a, c.params.id, edit as RV.ProfileEdit, !!dry_run);
  },
});
r({
  method: "POST",
  path: "/intake/items/{id}/approve",
  operationId: "approveIntakeItem",
  summary: "Mark a reviewed person as checked",
  scope: "write",
  body: z.object({ dry_run: z.boolean().optional() }),
  handler: (a, c) => RV.approveItem(a, c.params.id, !!c.body.dry_run),
});
r({
  method: "GET",
  path: "/intake/quality",
  operationId: "intakeQuality",
  summary: "Parsing quality: confidence, failures, OCR share, unsure fields, parsers",
  scope: "read",
  query: z.object({
    batch_id: z.string().uuid().optional(),
    days: z.coerce.number().int().min(1).max(365).default(30),
  }),
  handler: (a, c) => RV.qualityPanel(a, { batchId: c.query.batch_id, days: c.query.days }),
});

// ---- spreadsheet import ----------------------------------------------------------------------------------------------------------

const ImportBody = z.object({
  filename: z.string().min(1).max(255),
  content_base64: z.string().min(4),
  mapping: z.record(z.string(), z.string()).optional(),
});
r({
  method: "POST",
  path: "/intake/imports/preview",
  operationId: "previewIntakeImport",
  summary:
    "Dry run a CSV or XLSX: column mapping, sample rows, row errors, how many would be created or attached",
  scope: "read",
  body: ImportBody,
  handler: (a, c) =>
    S.previewImport(a, b64(c.body.content_base64), c.body.filename, c.body.mapping as S.Mapping),
});
r({
  method: "POST",
  path: "/intake/imports",
  operationId: "runIntakeImport",
  summary:
    "Import a CSV or XLSX through the intake pipeline (dry_run true only previews). Re-importing creates no duplicates",
  scope: "write",
  body: ImportBody.extend({
    job_id: z.string().uuid().nullable().optional(),
    pool_id: z.string().uuid().nullable().optional(),
    name: z.string().max(120).optional(),
    save_mapping_as: z.string().max(80).optional(),
    dry_run: z.boolean().default(true),
  }),
  handler: async (a, c) => {
    const bytes = b64(c.body.content_base64);
    if (c.body.dry_run)
      return {
        dry_run: true,
        ...(await S.previewImport(a, bytes, c.body.filename, c.body.mapping as S.Mapping)),
      };
    return created({
      dry_run: false,
      ...(await S.runImport(a, bytes, c.body.filename, {
        mapping: c.body.mapping as S.Mapping,
        jobId: c.body.job_id,
        poolId: c.body.pool_id,
        name: c.body.name,
        saveMappingAs: c.body.save_mapping_as,
      })),
    });
  },
});
r({
  method: "GET",
  path: "/intake/import-fields",
  operationId: "intakeImportFields",
  summary: "The fields a column can be mapped to",
  scope: "read",
  handler: async () => ({
    fields: S.IMPORT_FIELDS.map((f) => ({ key: f.key, label: f.label, required: f.required })),
  }),
});
r({
  method: "GET",
  path: "/intake/mappings",
  operationId: "listImportMappings",
  summary: "Saved column mappings",
  scope: "read",
  handler: async (a) => ({ mappings: await S.listMappings(a) }),
});
r({
  method: "POST",
  path: "/intake/mappings",
  operationId: "saveImportMapping",
  summary: "Save a column mapping under a name",
  scope: "write",
  body: z.object({ name: z.string().min(2).max(80), mapping: z.record(z.string(), z.string()) }),
  handler: async (a, c) =>
    created(await S.saveMapping(a, c.body.name, c.body.mapping as S.Mapping)),
});
r({
  method: "DELETE",
  path: "/intake/mappings/{id}",
  operationId: "deleteImportMapping",
  summary: "Delete a saved mapping",
  scope: "write",
  handler: async (a, c) => (await S.deleteMapping(a, c.params.id), { deleted: true }),
});

// ---- duplicates, merge, flags ----------------------------------------------------------------------------------------------------

r({
  method: "GET",
  path: "/intake/duplicates",
  operationId: "listDuplicates",
  summary: "Probable duplicates to merge or keep separate",
  scope: "read",
  query: z.object({
    status: z.enum(["open", "merged", "kept_separate"]).default("open"),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  }),
  handler: async (a, c) => ({ duplicates: await D.listDuplicates(a, c.query) }),
});
r({
  method: "POST",
  path: "/intake/duplicates/{id}/decide",
  operationId: "decideDuplicate",
  summary:
    "Merge the pair (survivor_id keeps the history; default is the older record) or keep them separate",
  scope: "write",
  body: z.object({
    action: z.enum(["merge", "keep_separate"]),
    survivor_id: z.string().uuid().optional(),
    dry_run: z.boolean().optional(),
  }),
  handler: (a, c) =>
    D.decideDuplicate(
      a,
      c.params.id,
      { action: c.body.action, survivorId: c.body.survivor_id },
      !!c.body.dry_run,
    ),
});
r({
  method: "POST",
  path: "/candidates/{id}/merge",
  operationId: "mergeCandidates",
  summary:
    "Merge another candidate record into this one (this one survives). Undo works for 7 days",
  scope: "write",
  body: z.object({
    other_id: z.string().uuid(),
    field_choices: z.record(z.string(), z.enum(["survivor", "merged"])).optional(),
    dry_run: z.boolean().default(true),
  }),
  handler: (a, c) =>
    M.mergeCandidates(a, c.params.id, c.body.other_id, {
      fieldChoices: c.body.field_choices as never,
      dryRun: c.body.dry_run,
    }),
});
r({
  method: "GET",
  path: "/candidates/{id}/merges",
  operationId: "listCandidateMerges",
  summary: "Merge history of a person, with the undo window",
  scope: "read",
  handler: async (a, c) => ({ merges: await M.listMerges(a, c.params.id) }),
});
r({
  method: "POST",
  path: "/merges/{id}/undo",
  operationId: "undoMerge",
  summary: "Undo a merge inside its 7 day window",
  scope: "write",
  body: z.object({}),
  handler: (a, c) => M.undoMerge(a, c.params.id),
});
r({
  method: "GET",
  path: "/candidates/{id}/flags",
  operationId: "candidateFlags",
  summary: "Manipulation attempts found in this person's files and answers, with the exact text",
  scope: "read",
  handler: async (a, c) => ({ flags: await F.candidateFlags(a, c.params.id) }),
});
r({
  method: "GET",
  path: "/intake/flags",
  operationId: "listFlags",
  summary: "Manipulation flags across the workspace",
  scope: "read",
  query: z.object({
    status: z.enum(["open", "dismissed", "confirmed"]).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
  }),
  handler: async (a, c) => ({ flags: await F.listFlags(a, c.query) }),
});
r({
  method: "POST",
  path: "/flags/{id}/decide",
  operationId: "decideFlag",
  summary: "Dismiss a flag (false alarm) or confirm it. Never changes a score or stage",
  scope: "write",
  body: z.object({
    status: z.enum(["dismissed", "confirmed"]),
    note: z.string().max(500).optional(),
    dry_run: z.boolean().optional(),
  }),
  handler: (a, c) =>
    F.decideFlag(a, c.params.id, { status: c.body.status, note: c.body.note }, !!c.body.dry_run),
});

// ---- one application from another system -----------------------------------------------------------------------------------------

r({
  method: "POST",
  path: "/intake/applications",
  operationId: "submitIntakeApplication",
  summary:
    "Submit one application (resume file and/or form fields) from an agency portal, website or automation",
  scope: "write",
  body: z.object({
    job_id: z.string().uuid().optional(),
    pool_id: z.string().uuid().optional(),
    source_key: z.string().max(40).default("agency"),
    resume: FileJson.optional(),
    fields: z
      .object({
        full_name: z.string().max(160).optional(),
        email: z.string().max(200).optional(),
        phone: z.string().max(40).optional(),
        city: z.string().max(80).optional(),
        linkedin: z.string().max(300).optional(),
        current_company: z.string().max(160).optional(),
        current_title: z.string().max(160).optional(),
        experience_years: z.union([z.number(), z.string()]).optional(),
        notice_period_days: z.union([z.number(), z.string()]).optional(),
        current_ctc: z.union([z.number(), z.string()]).optional(),
        expected_ctc: z.union([z.number(), z.string()]).optional(),
      })
      .optional(),
    cover_note: z.string().max(10000).optional(),
    answers: z
      .array(z.object({ question: z.string().max(500), answer: z.string().max(5000) }))
      .max(50)
      .optional(),
    consent: z.object({
      given: z.boolean(),
      channel: z.string().max(40),
      text_version: z.string().max(40),
    }),
    idempotency_key: z.string().max(200).optional(),
  }),
  handler: async (a, c) => {
    const f = c.body.fields ?? {};
    const res = await submitApplication({
      workspaceId: a.workspaceId,
      submittedBy: a.userId,
      sourceKey: c.body.source_key,
      jobId: c.body.job_id,
      poolId: c.body.pool_id,
      resume: c.body.resume
        ? { filename: c.body.resume.filename, bytes: b64(c.body.resume.content_base64) }
        : null,
      fields: {
        fullName: f.full_name,
        email: f.email,
        phone: f.phone,
        city: f.city,
        linkedin: f.linkedin,
        currentCompany: f.current_company,
        currentTitle: f.current_title,
        experienceYears: f.experience_years,
        noticePeriodDays: f.notice_period_days,
        currentCtc: f.current_ctc,
        expectedCtc: f.expected_ctc,
      },
      coverNote: c.body.cover_note,
      answers: c.body.answers,
      consent: {
        given: c.body.consent.given,
        channel: c.body.consent.channel,
        textVersion: c.body.consent.text_version,
      },
      idempotencyKey: c.body.idempotency_key,
    });
    if (!res.ok) throw E.invalid(res.error);
    return created(res);
  },
});

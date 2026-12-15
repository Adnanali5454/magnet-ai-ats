/* eslint-disable @typescript-eslint/no-explicit-any */
/** Phase 1 part B MCP tools: bulk intake, batches, review, spreadsheet import, duplicates, merge, manipulation flags. Docs: docs/mcp-tools/intake.md. */
import { z } from "zod";
import { actorFromAuth } from "../../ats/actor";
import type { Actor } from "../../ats/ctx";
import * as B from "../../intake/batches";
import * as D from "../../intake/duplicates";
import * as F from "../../intake/flags";
import { submitApplication } from "../../intake/ingest";
import * as M from "../../intake/merge";
import * as RV from "../../intake/review";
import * as S from "../../intake/spreadsheet";
import { registerMcpTool, SCOPE_READ, SCOPE_WRITE, type ToolContext } from "../registry";

const dry_run = z
  .boolean()
  .default(true)
  .describe("true (default) only shows what would happen; set false to do it");
const uuid = z.string().uuid();
const GROUP = "intake";
const b64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const FileIn = z.object({ filename: z.string().max(255), content_base64: z.string().min(4) });

function read<S extends z.ZodRawShape>(d: {
  name: string;
  title: string;
  description: string;
  shape?: S;
  run(a: Actor, args: z.infer<z.ZodObject<S>>): Promise<unknown>;
}) {
  registerMcpTool({
    name: d.name,
    group: GROUP,
    title: d.title,
    description: d.description,
    scope: SCOPE_READ,
    readOnly: true,
    input: d.shape ? z.object(d.shape) : undefined,
    run: (args: any, ctx: ToolContext) => d.run(actorFromAuth(ctx.db, ctx.auth, "mcp"), args ?? {}),
  });
}
/** Write tools: `dry_run` defaults to true. `would` runs without writing (a service dry run), or the input is echoed. */
function write<S extends z.ZodRawShape>(d: {
  name: string;
  title: string;
  description: string;
  shape?: S;
  would?: (a: Actor, args: z.infer<z.ZodObject<S>>) => Promise<unknown>;
  run(a: Actor, args: z.infer<z.ZodObject<S>>): Promise<unknown>;
}) {
  registerMcpTool({
    name: d.name,
    group: GROUP,
    title: d.title,
    description: `${d.description} Changes data: dry_run defaults to true.`,
    scope: SCOPE_WRITE,
    input: z.object({ ...(d.shape ?? ({} as S)), dry_run } as any),
    async run(args: any, ctx: ToolContext) {
      const a = actorFromAuth(ctx.db, ctx.auth, "mcp");
      const { dry_run: dr, ...rest } = args;
      if (dr !== false)
        return d.would ? d.would(a, rest) : { dry_run: true, would: d.title, input: rest };
      return d.run(a, rest);
    },
  });
}

read({
  name: "intake_batches_list",
  title: "List upload batches",
  description:
    "Recent bulk upload and import batches with counts (in progress, parsed, needs review, duplicate, failed).",
  shape: { limit: z.number().int().min(1).max(100).optional() },
  run: (a, x) => B.listBatches(a, { limit: x.limit }),
});
read({
  name: "intake_batch_status",
  title: "Batch status",
  description:
    "Live status of one batch: counts, whether it is done, and the failed files with the plain reason.",
  shape: { batch_id: uuid },
  run: async (a, x) => ({
    batch: await B.getBatch(a, x.batch_id),
    failed: (await B.listItems(a, x.batch_id, { status: "failed", limit: 50 })).data.map((i) => ({
      id: i.id,
      filename: i.filename,
      status: i.status,
      reason: i.reason,
    })),
  }),
});
read({
  name: "intake_items_list",
  title: "List batch files",
  description: "Files of a batch. status: in_progress, parsed, needs_review, duplicate, failed.",
  shape: {
    batch_id: uuid,
    status: z.string().optional(),
    limit: z.number().int().min(1).max(500).optional(),
  },
  run: (a, x) => B.listItems(a, x.batch_id, { status: x.status, limit: x.limit }),
});
read({
  name: "intake_review_queue",
  title: "Review queue",
  description:
    "People whose parsed fields need a look, lowest quality first, with the fields to check.",
  shape: { batch_id: uuid.optional(), limit: z.number().int().min(1).max(200).optional() },
  run: async (a, x) => ({
    items: await RV.reviewQueue(a, { batchId: x.batch_id, limit: x.limit }),
  }),
});
read({
  name: "intake_item_get",
  title: "Get a parsed file",
  description:
    "One item: parsed profile with confidence per field, fields to check, manipulation flags, parse details.",
  shape: { item_id: uuid },
  run: (a, x) => RV.getReviewItem(a, x.item_id),
});
read({
  name: "intake_quality",
  title: "Parsing quality",
  description:
    "How well intake reads files: average confidence, failures and their reasons, OCR share, the fields most often unsure.",
  shape: { batch_id: uuid.optional(), days: z.number().int().min(1).max(365).optional() },
  run: (a, x) => RV.qualityPanel(a, { batchId: x.batch_id, days: x.days }),
});
read({
  name: "duplicates_list",
  title: "List probable duplicates",
  description:
    "Probable duplicate pairs found by intake (email, phone, LinkedIn, name plus company), side by side.",
  shape: { status: z.enum(["open", "merged", "kept_separate"]).optional() },
  run: async (a, x) => ({ duplicates: await D.listDuplicates(a, { status: x.status }) }),
});
read({
  name: "candidate_flags",
  title: "Manipulation flags of a person",
  description:
    "Hidden or injected instructions found in a person's files and answers, with the exact text and the recruiter's decision.",
  shape: { candidate_id: uuid },
  run: async (a, x) => ({ flags: await F.candidateFlags(a, x.candidate_id) }),
});
read({
  name: "intake_flags_list",
  title: "List manipulation flags",
  description: "Manipulation flags across the workspace. status: open, dismissed, confirmed.",
  shape: { status: z.enum(["open", "dismissed", "confirmed"]).optional() },
  run: async (a, x) => ({ flags: await F.listFlags(a, { status: x.status }) }),
});
read({
  name: "intake_import_preview",
  title: "Preview a spreadsheet import",
  description:
    "Dry run of a CSV or XLSX (base64): column mapping, sample rows, row errors, how many people would be created or attached to existing people.",
  shape: {
    filename: z.string(),
    content_base64: z.string(),
    mapping: z.record(z.string(), z.string()).optional(),
  },
  run: (a, x) => S.previewImport(a, b64(x.content_base64), x.filename, x.mapping as S.Mapping),
});

write({
  name: "intake_batch_create",
  title: "Create an upload batch",
  description: "Start a batch and map it to a job or a talent pool.",
  shape: {
    name: z.string().max(120).optional(),
    job_id: uuid.nullable().optional(),
    pool_id: uuid.nullable().optional(),
  },
  run: async (a, x) => B.createBatch(a, { name: x.name, jobId: x.job_id, poolId: x.pool_id }),
});
write({
  name: "intake_upload_resumes",
  title: "Upload resumes",
  description:
    "Add resume files (base64, up to 20 per call; PDF, DOCX, DOC, RTF, ODT, TXT, HTML, EML, images, or a ZIP) to a batch. Files already received are skipped, so a call can be repeated safely.",
  shape: { batch_id: uuid, files: z.array(FileIn).min(1).max(20) },
  would: (a, x) =>
    B.previewFiles(
      a,
      x.batch_id,
      x.files.map((f: any) => ({ filename: f.filename, bytes: b64(f.content_base64) })),
    ),
  run: (a, x) =>
    B.addFiles(
      a,
      x.batch_id,
      x.files.map((f: any) => ({ filename: f.filename, bytes: b64(f.content_base64) })),
    ),
});
write({
  name: "intake_batch_retry",
  title: "Retry failed files",
  description: "Retry the failed files of a batch (not blocked or cancelled ones).",
  shape: { batch_id: uuid, item_ids: z.array(uuid).max(500).optional() },
  would: (a, x) => B.retryItems(a, x.batch_id, { itemIds: x.item_ids, dryRun: true }),
  run: (a, x) => B.retryItems(a, x.batch_id, { itemIds: x.item_ids }),
});
write({
  name: "intake_batch_cancel",
  title: "Cancel a batch",
  description: "Stop a batch: waiting files fail with the reason 'cancelled'.",
  shape: { batch_id: uuid },
  run: (a, x) => B.cancelBatch(a, x.batch_id),
});
write({
  name: "intake_item_edit",
  title: "Fix parsed fields",
  description:
    "Edit parsed fields of a file (fullName, email, phone, headline, location, skills, experience, education, ...). Edited fields get full confidence.",
  shape: { item_id: uuid, edit: z.record(z.string(), z.unknown()) },
  would: (a, x) => RV.editItem(a, x.item_id, x.edit as RV.ProfileEdit, true),
  run: (a, x) => RV.editItem(a, x.item_id, x.edit as RV.ProfileEdit, false),
});
write({
  name: "intake_item_approve",
  title: "Mark a person as checked",
  description: "Approve a reviewed file.",
  shape: { item_id: uuid },
  would: (a, x) => RV.approveItem(a, x.item_id, true),
  run: (a, x) => RV.approveItem(a, x.item_id, false),
});
write({
  name: "intake_import_run",
  title: "Import a spreadsheet",
  description:
    "Import a CSV or XLSX (base64) through the intake pipeline. Re-importing the same sheet creates no duplicates.",
  shape: {
    filename: z.string(),
    content_base64: z.string(),
    mapping: z.record(z.string(), z.string()).optional(),
    job_id: uuid.nullable().optional(),
    pool_id: uuid.nullable().optional(),
    save_mapping_as: z.string().max(80).optional(),
  },
  would: async (a, x) => ({
    dry_run: true,
    ...(await S.previewImport(a, b64(x.content_base64), x.filename, x.mapping as S.Mapping)),
  }),
  run: (a, x) =>
    S.runImport(a, b64(x.content_base64), x.filename, {
      mapping: x.mapping as S.Mapping,
      jobId: x.job_id,
      poolId: x.pool_id,
      saveMappingAs: x.save_mapping_as,
    }),
});
write({
  name: "duplicates_decide",
  title: "Decide on a duplicate pair",
  description: "Merge the pair or keep the two people separate.",
  shape: {
    duplicate_id: uuid,
    action: z.enum(["merge", "keep_separate"]),
    survivor_id: uuid.optional(),
  },
  would: (a, x) =>
    D.decideDuplicate(a, x.duplicate_id, { action: x.action, survivorId: x.survivor_id }, true),
  run: (a, x) =>
    D.decideDuplicate(a, x.duplicate_id, { action: x.action, survivorId: x.survivor_id }, false),
});
write({
  name: "candidates_merge",
  title: "Merge two candidate records",
  description:
    "Merge another record into this person (one person, many applications). Undo is possible for 7 days.",
  shape: {
    survivor_id: uuid,
    other_id: uuid,
    field_choices: z.record(z.string(), z.enum(["survivor", "merged"])).optional(),
  },
  would: (a, x) => M.mergeCandidates(a, x.survivor_id, x.other_id, { dryRun: true }),
  run: (a, x) =>
    M.mergeCandidates(a, x.survivor_id, x.other_id, { fieldChoices: x.field_choices as never }),
});
write({
  name: "merges_undo",
  title: "Undo a merge",
  description: "Undo a merge inside its 7 day window.",
  shape: { merge_id: uuid },
  would: async (a, x) => ({
    dry_run: true,
    would:
      "undo this merge and give back the merged person's files, applications, notes and contacts",
    merge_id: x.merge_id,
  }),
  run: (a, x) => M.undoMerge(a, x.merge_id),
});
write({
  name: "flags_decide",
  title: "Decide on a manipulation flag",
  description:
    "Dismiss (false alarm) or confirm a flag. A flag never changes a score or stage by itself.",
  shape: {
    flag_id: uuid,
    status: z.enum(["dismissed", "confirmed"]),
    note: z.string().max(500).optional(),
  },
  would: (a, x) => F.decideFlag(a, x.flag_id, { status: x.status, note: x.note }, true),
  run: (a, x) => F.decideFlag(a, x.flag_id, { status: x.status, note: x.note }),
});
write({
  name: "intake_submit_application",
  title: "Submit one application",
  description:
    "Submit one application (a resume file and/or form fields) for a job. The same email adds the application to the existing person.",
  shape: {
    job_id: uuid.optional(),
    pool_id: uuid.optional(),
    source_key: z.string().max(40).optional(),
    resume: FileIn.optional(),
    full_name: z.string().max(160).optional(),
    email: z.string().max(200).optional(),
    phone: z.string().max(40).optional(),
    cover_note: z.string().max(10000).optional(),
    consent_given: z.boolean(),
    consent_text_version: z.string().max(40),
  },
  run: async (a, x) => {
    const r = await submitApplication({
      workspaceId: a.workspaceId,
      submittedBy: a.userId,
      sourceKey: x.source_key ?? "agency",
      jobId: x.job_id,
      poolId: x.pool_id,
      resume: x.resume
        ? { filename: x.resume.filename, bytes: b64(x.resume.content_base64) }
        : null,
      fields: { fullName: x.full_name, email: x.email, phone: x.phone },
      coverNote: x.cover_note,
      consent: { given: x.consent_given, channel: "mcp", textVersion: x.consent_text_version },
    });
    return r;
  },
});

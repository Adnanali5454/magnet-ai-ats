/* eslint-disable @typescript-eslint/no-explicit-any */
/** Phase 1 part A MCP tools: requisitions, jobs, candidates, applications, pools, tasks. Docs: docs/mcp-tools/ats.md. */
import { z } from "zod";
import { actorFromAuth } from "../../ats/actor";
import * as A from "../../ats/applications";
import * as AI from "../../ats/ai-panel";
import * as C from "../../ats/candidates";
import * as CRM from "../../ats/crm";
import type { Actor } from "../../ats/ctx";
import * as J from "../../ats/jobs";
import * as R from "../../ats/requisitions";
import { registerMcpTool, SCOPE_READ, SCOPE_WRITE, type ToolContext } from "../registry";

const dry_run = z
  .boolean()
  .default(true)
  .describe("true (default) only shows what would happen; set false to do it");
const uuid = z.string().uuid();

interface Def<S extends z.ZodRawShape> {
  name: string;
  group: string;
  title: string;
  description: string;
  shape?: S;
  /** write tools: say what would happen on a dry run (default: echo the validated input) */
  would?: (args: z.infer<z.ZodObject<S>>) => string;
  /** the tool handles dry_run itself (it validates against real data) */
  selfDry?: boolean;
  run(a: Actor, args: z.infer<z.ZodObject<S>> & { dry_run?: boolean }): Promise<unknown>;
}
function read<S extends z.ZodRawShape>(d: Def<S>) {
  registerMcpTool({
    name: d.name,
    group: d.group,
    title: d.title,
    description: d.description,
    scope: SCOPE_READ,
    readOnly: true,
    input: d.shape ? z.object(d.shape) : undefined,
    run: (args: any, ctx: ToolContext) => d.run(actorFromAuth(ctx.db, ctx.auth, "mcp"), args ?? {}),
  });
}
function write<S extends z.ZodRawShape>(d: Def<S>) {
  registerMcpTool({
    name: d.name,
    group: d.group,
    title: d.title,
    description: `${d.description} Changes data: dry_run defaults to true.`,
    scope: SCOPE_WRITE,
    input: z.object({ ...(d.shape ?? ({} as S)), dry_run } as any),
    async run(args: any, ctx: ToolContext) {
      const actor = actorFromAuth(ctx.db, ctx.auth, "mcp");
      if (args.dry_run !== false && !d.selfDry) {
        const rest = { ...args };
        delete rest.dry_run;
        return { dry_run: true, would: d.would ? d.would(rest) : `${d.title}`, input: rest };
      }
      return d.run(actor, { ...args, dry_run: args.dry_run !== false });
    },
  });
}

// requisitions
read({
  name: "org_options",
  group: "requisitions",
  title: "Departments and designations",
  description: "Departments, designations, grades and branches copied from HRIS.",
  run: (a) => R.orgOptions(a),
});
read({
  name: "requisitions_list",
  group: "requisitions",
  title: "List requisitions",
  description: "Requisitions you can see. Filter by status, mine or waiting_for_me.",
  shape: {
    status: z.string().optional(),
    mine: z.boolean().optional(),
    waiting_for_me: z.boolean().optional(),
  },
  run: (a, x) => R.listRequisitions(a, x),
});
read({
  name: "requisitions_get",
  group: "requisitions",
  title: "Get a requisition",
  description: "One requisition with its approval steps.",
  shape: { id: uuid },
  run: (a, x) => R.get(a, x.id),
});
write({
  name: "requisitions_create",
  group: "requisitions",
  title: "Raise a requisition",
  description:
    "Creates a requisition (department, designation, headcount, budget band, reason, urgency); submit=true sends it for approval.",
  shape: { ...R.RequisitionInput.shape, submit: z.boolean().default(false) },
  would: (x: any) =>
    `raise requisition "${x.title}" for ${x.department}${x.submit ? " and send it for approval" : ""}`,
  run: (a, x: any) => R.createRequisition(a, x, { submit: x.submit }),
});
write({
  name: "requisitions_decide",
  group: "requisitions",
  title: "Approve or reject a requisition step",
  description:
    "Approves or rejects the step that is waiting for you. A reason is needed to reject.",
  shape: {
    id: uuid,
    decision: z.enum(["approve", "reject"]),
    comment: z.string().max(2000).optional(),
  },
  would: (x) => `${x.decision} requisition ${x.id}`,
  run: (a, x) => R.decideRequisition(a, x.id, x.decision, x.comment),
});

// jobs
read({
  name: "jobs_list",
  group: "jobs",
  title: "List jobs",
  description: "Jobs you can see, with application counts.",
  shape: {
    status: z.string().optional(),
    q: z.string().optional(),
    templates: z.boolean().optional(),
  },
  run: (a, x) => J.listJobs(a, x),
});
read({
  name: "jobs_get",
  group: "jobs",
  title: "Get a job",
  description: "A job with stages, scorecards, hiring team and screening criteria.",
  shape: { id: uuid },
  run: (a, x) => J.getJob(a, x.id),
});
read({
  name: "jobs_pipeline",
  group: "jobs",
  title: "Job pipeline",
  description: "Stages with counts and the candidate cards of a job (up to 5,000).",
  shape: { id: uuid, status: z.string().optional() },
  run: (a, x) => A.pipelineForJob(a, x.id, { status: x.status }),
});
write({
  name: "jobs_create",
  group: "jobs",
  title: "Create a job",
  description:
    "Creates a draft job; stages come from the pipeline template (tech, sales, ops, design, interns, mentors).",
  shape: J.JobInput.shape,
  would: (x: any) => `create a ${x.pipelineTemplate ?? "tech"} job "${x.title}"`,
  run: (a, x: any) => J.createJob(a, x),
});
write({
  name: "jobs_update",
  group: "jobs",
  title: "Edit a job",
  description: "Changes fields of a job. Editing the description needs a new approval.",
  shape: { id: uuid, ...J.JobPatch.shape },
  would: (x: any) => `update job ${x.id}`,
  run: (a, { id, dry_run: _d, ...patch }: any) => J.updateJob(a, id, patch),
});
write({
  name: "jobs_set_status",
  group: "jobs",
  title: "Publish, hold, close, archive or reopen a job",
  description: "Publishing needs an approved description. Closing and reopening are logged.",
  shape: {
    id: uuid,
    action: z.enum(["publish", "hold", "close", "archive", "reopen"]),
    reason: z.string().optional(),
  },
  would: (x) => `${x.action} job ${x.id}`,
  run: (a, x) => J.jobAction(a, x.id, x.action, x.reason),
});
write({
  name: "jobs_clone",
  group: "jobs",
  title: "Clone a job or save a template",
  description: "Copies a job with its stages and scorecards as a draft, or as a reusable template.",
  shape: { id: uuid, title: z.string().optional(), as_template: z.boolean().default(false) },
  would: (x) => `clone job ${x.id}${x.as_template ? " as a template" : ""}`,
  run: (a, x) => J.cloneJob(a, x.id, { title: x.title, asTemplate: x.as_template }),
});
write({
  name: "jobs_draft_description",
  group: "jobs",
  title: "AI drafts a job description",
  description:
    "Drafts a job description in the company voice with an inclusive language check, social posts and screening criteria. Stored as a draft; a person edits and approves.",
  shape: { id: uuid, notes: z.string().min(2).max(4000), skills: z.array(z.string()).optional() },
  would: (x) => `draft a description for job ${x.id} (uses AI, small cost)`,
  run: (a, x) => J.draftDescription(a, x.id, x),
});
write({
  name: "jobs_approve_description",
  group: "jobs",
  title: "Approve the job description",
  description: "A person confirms the description is ready to publish.",
  shape: { id: uuid },
  would: (x) => `approve the description of job ${x.id}`,
  run: (a, x) => J.approveDescription(a, x.id),
});
write({
  name: "jobs_set_stages",
  group: "jobs",
  title: "Set the stages of a job",
  description:
    "Replaces stages (name, kind, SLA hours, scorecard required). First must be applied, last hired.",
  shape: { id: uuid, stages: z.array(J.StageInput) },
  would: (x) => `set ${x.stages.length} stages on job ${x.id}`,
  run: (a, x) => J.setStages(a, x.id, x.stages),
});

// candidates
read({
  name: "candidates_search",
  group: "candidates",
  title: "Search candidates",
  description:
    "Full text search and filters. Contact details are not in the list; use candidates_get.",
  shape: {
    q: z.string().optional(),
    job_id: uuid.optional(),
    tag: z.string().optional(),
    pool_id: uuid.optional(),
    city: z.string().optional(),
    skill: z.string().optional(),
    status: z.string().optional(),
    limit: z.number().int().min(1).max(100).default(25),
    cursor: z.string().optional(),
  },
  run: (a, x) => C.listCandidates(a, x),
});
read({
  name: "candidates_get",
  group: "candidates",
  title: "Get a candidate (360)",
  description:
    "Profile, applications, tags, pools, files, consent and duplicate warnings. Contact and pay fields only for roles allowed to see them (logged).",
  shape: { id: uuid },
  run: (a, x) => C.getCandidate(a, x.id),
});
read({
  name: "candidates_timeline",
  group: "candidates",
  title: "Candidate timeline",
  description: "Every touch, newest first.",
  shape: { id: uuid },
  run: (a, x) => A.applicationTimeline(a, x.id),
});
write({
  name: "candidates_create",
  group: "candidates",
  title: "Add a candidate",
  description:
    "Adds a person; stops with the matches when the email or phone already exists. Optional jobId also creates the application.",
  shape: C.CandidateInput.shape,
  would: (x: any) => `add candidate "${x.fullName}"`,
  run: (a, x: any) => C.createCandidate(a, x),
});
write({
  name: "candidates_update",
  group: "candidates",
  title: "Edit a candidate",
  description: "Changes profile fields.",
  shape: { id: uuid, ...C.CandidatePatch.shape },
  would: (x: any) => `update candidate ${x.id}`,
  run: (a, { id, dry_run: _d, ...p }: any) => C.updateCandidate(a, id, p),
});
write({
  name: "candidates_add_tag",
  group: "candidates",
  title: "Tag a candidate",
  description: "Adds a tag (created if new).",
  shape: { id: uuid, tag: z.string().min(1).max(40) },
  would: (x) => `tag ${x.id} with ${x.tag}`,
  run: (a, x) => CRM.addTag(a, x.id, x.tag),
});
write({
  name: "candidates_add_note",
  group: "candidates",
  title: "Add a note",
  description: "Adds a note (encrypted at rest). Private notes are only for you and Magnet Admin.",
  shape: {
    id: uuid,
    body: z.string().min(1).max(5000),
    is_private: z.boolean().default(false),
    mentions: z.array(uuid).default([]),
  },
  would: (x) => `add a note on ${x.id}`,
  run: (a, x) =>
    CRM.addNote(a, x.id, { body: x.body, isPrivate: x.is_private, mentions: x.mentions }),
});

// applications
read({
  name: "applications_list",
  group: "applications",
  title: "List applications",
  description: "Applications with candidate card fields. Filter by job, stage, status, score, tag.",
  shape: {
    job_id: uuid.optional(),
    stage_id: uuid.optional(),
    status: z.string().optional(),
    q: z.string().optional(),
    min_score: z.number().optional(),
    tag: z.string().optional(),
    limit: z.number().int().min(1).max(500).default(100),
  },
  run: (a, x) =>
    A.queryApplications(a, {
      jobId: x.job_id,
      stageId: x.stage_id,
      status: x.status,
      q: x.q,
      minScore: x.min_score,
      tag: x.tag,
      limit: x.limit,
    }),
});
read({
  name: "applications_ai_panel",
  group: "applications",
  title: "AI panel for an application",
  description:
    "Stored match score with criteria, evidence, model version and time, plus a suggested next action. Does not call AI.",
  shape: { id: uuid },
  run: (a, x) => AI.aiPanel(a, x.id),
});
read({
  name: "rejection_reasons",
  group: "applications",
  title: "Rejection and withdraw reasons",
  description: "The reason taxonomy to use when rejecting.",
  shape: { kind: z.enum(["reject", "withdraw"]).optional() },
  run: (a, x) => A.listReasons(a, x.kind),
});
write({
  name: "applications_create",
  group: "applications",
  title: "Put a candidate into a job",
  description: "Creates the application in the first stage.",
  shape: { candidate_id: uuid, job_id: uuid },
  would: (x) => `add ${x.candidate_id} to job ${x.job_id}`,
  run: (a, x) => A.addApplication(a, { candidateId: x.candidate_id, jobId: x.job_id }),
});
write({
  name: "applications_move",
  group: "applications",
  title: "Move an application to a stage",
  description:
    "Stage rules apply (for example a scorecard before moving on). A person asked for this move.",
  shape: { id: uuid, stage_id: uuid },
  selfDry: true,
  run: (a, x) => A.moveApplication(a, x.id, x.stage_id, { dryRun: x.dry_run }),
});
write({
  name: "applications_bulk_move",
  group: "applications",
  title: "Move many applications",
  description: "Up to 500. The dry run shows which would be blocked and why.",
  shape: { ids: z.array(uuid).min(1).max(500), stage_id: uuid },
  selfDry: true,
  run: (a, x) => A.bulkMove(a, x.ids, x.stage_id, { dryRun: x.dry_run }),
});
write({
  name: "applications_reject",
  group: "applications",
  title: "Reject an application",
  description:
    "Needs a reason from rejection_reasons. Stores a template message stub; nothing is sent. Only on a person's instruction.",
  shape: {
    id: uuid,
    reason_id: uuid,
    note: z.string().max(1000).optional(),
    template: z.string().optional(),
  },
  selfDry: true,
  run: (a, x) =>
    A.rejectApplication(
      a,
      x.id,
      { reasonId: x.reason_id, note: x.note, template: x.template },
      x.dry_run,
    ),
});
write({
  name: "applications_bulk_reject",
  group: "applications",
  title: "Reject many applications",
  description: "Up to 500 with one reason. Only on a person's instruction.",
  shape: {
    ids: z.array(uuid).min(1).max(500),
    reason_id: uuid,
    note: z.string().max(1000).optional(),
    template: z.string().optional(),
  },
  selfDry: true,
  run: (a, x) =>
    A.bulkReject(
      a,
      x.ids,
      { reasonId: x.reason_id, note: x.note, template: x.template },
      x.dry_run,
    ),
});
write({
  name: "applications_reopen",
  group: "applications",
  title: "Reopen an application",
  description:
    "Brings a rejected or withdrawn application back to its old stage. Undoing a hire needs a Magnet Admin and a reason.",
  shape: { id: uuid, stage_id: uuid.optional(), reason: z.string().max(500).optional() },
  selfDry: true,
  run: (a, x) =>
    A.reopenApplication(a, x.id, { stageId: x.stage_id, reason: x.reason, dryRun: x.dry_run }),
});
write({
  name: "applications_score",
  group: "applications",
  title: "Run the AI match score",
  description:
    "Scores the application against the job's human-approved rubric with evidence. Refused (409) while the job has no approved rubric. Uses the AI gateway (mock without keys). A person decides what to do with it.",
  shape: { id: uuid },
  would: (x) => `run the match score for ${x.id} (uses AI, small cost)`,
  run: (a, x) => AI.runMatch(a, x.id),
});

// pools and tasks
read({
  name: "pools_list",
  group: "pools",
  title: "List talent pools",
  description: "Pools with member counts.",
  run: (a) => CRM.listPools(a),
});
write({
  name: "pools_create",
  group: "pools",
  title: "Create a talent pool",
  description: "Creates an empty pool.",
  shape: {
    name: z.string().min(2).max(80),
    description: z.string().optional(),
    kind: z.enum(CRM.POOL_KINDS).optional(),
  },
  would: (x) => `create pool ${x.name}`,
  run: (a, x) => CRM.createPool(a, x),
});
write({
  name: "pools_add_member",
  group: "pools",
  title: "Add a candidate to a pool",
  description: "Adds a candidate to a talent pool.",
  shape: { pool_id: uuid, candidate_id: uuid },
  would: (x) => `add ${x.candidate_id} to pool ${x.pool_id}`,
  run: (a, x) => CRM.addToPool(a, x.pool_id, x.candidate_id),
});
read({
  name: "tasks_list",
  group: "tasks",
  title: "List tasks",
  description: "Your open tasks (SLA nudges included).",
  shape: { status: z.string().optional(), candidate_id: uuid.optional() },
  run: (a, x) => CRM.listTasks(a, { status: x.status, candidateId: x.candidate_id }),
});
write({
  name: "tasks_create",
  group: "tasks",
  title: "Create a task",
  description: "Creates a task, optionally linked to a candidate.",
  shape: {
    title: z.string().min(2).max(200),
    candidate_id: uuid.optional(),
    assignee_id: uuid.optional(),
    due_at: z.string().datetime().optional(),
  },
  would: (x) => `create task "${x.title}"`,
  run: (a, x) =>
    CRM.createTask(a, {
      title: x.title,
      candidateId: x.candidate_id,
      assigneeId: x.assignee_id,
      dueAt: x.due_at,
    }),
});
write({
  name: "tasks_complete",
  group: "tasks",
  title: "Complete a task",
  description: "Marks a task done.",
  shape: { id: uuid },
  would: (x) => `complete task ${x.id}`,
  run: (a, x) => CRM.completeTask(a, x.id),
});

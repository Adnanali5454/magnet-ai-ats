/* eslint-disable @typescript-eslint/no-explicit-any */
/** Phase 1 part A resources: requisitions, jobs, candidates, applications, pools, tags, notes, tasks, views. Thin: validation here, rules in src/server/ats. */
import { z } from "zod";
import { actorFromAuth } from "../ats/actor";
import * as A from "../ats/applications";
import * as AI from "../ats/ai-panel";
import * as C from "../ats/candidates";
import * as CRM from "../ats/crm";
import type { Actor } from "../ats/ctx";
import * as J from "../ats/jobs";
import * as R from "../ats/requisitions";
import { PIPELINE_TEMPLATES, MESSAGE_TEMPLATES } from "@/lib/ats";
import { defineRoute, type RouteContext } from "./router";

const Obj = z.record(z.string(), z.unknown());
const Any = z.unknown();
const idParam = (ctx: RouteContext<any, any>) => ctx.params.id;
const via = (ctx: RouteContext<any, any>) => (ctx.auth.keyId.startsWith("session") ? "web" : "api");
const actor = (ctx: RouteContext<any, any>): Actor =>
  actorFromAuth(
    ctx.db,
    ctx.auth,
    via(ctx),
    ctx.request.headers.get("x-forwarded-for")?.split(",")[0]?.trim(),
  );
const page = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(200).optional(),
});
const bool = z.enum(["true", "false"]).transform((v) => v === "true");

type Def = Parameters<typeof defineRoute>[0];
const r = (
  d: Omit<Def, "handler" | "response" | "tag"> & {
    tag: string;
    response?: z.ZodType;
    handler: (a: Actor, ctx: RouteContext<any, any>) => Promise<any>;
  },
) =>
  defineRoute({
    ...d,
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
const pg = (x: { data: unknown[]; next_cursor: string | null }) => ({ __page: true, ...x });

// ---- requisitions -----------------------------------------------------------------------------------------------------------------
r({
  method: "GET",
  path: "/org-options",
  operationId: "orgOptions",
  summary: "Departments, designations, grades and branches from HRIS",
  tag: "Requisitions",
  scope: "read",
  handler: (a) => R.orgOptions(a),
});
r({
  method: "GET",
  path: "/approval-chain",
  operationId: "getApprovalChain",
  summary: "The requisition approval chain",
  tag: "Requisitions",
  scope: "read",
  response: z.array(Obj),
  handler: (a) => R.getApprovalChain(a),
});
r({
  method: "PUT",
  path: "/approval-chain",
  operationId: "setApprovalChain",
  summary: "Change the requisition approval chain (Magnet Admin)",
  tag: "Requisitions",
  scope: "write",
  body: z.object({ steps: z.array(R.ChainStep) }),
  response: z.array(Obj),
  handler: (a, c) => R.setApprovalChain(a, c.body.steps),
});
r({
  method: "GET",
  path: "/requisitions",
  operationId: "listRequisitions",
  summary: "Requisitions you can see",
  tag: "Requisitions",
  scope: "read",
  list: true,
  query: z.object({
    status: z.string().optional(),
    mine: bool.optional(),
    waiting_for_me: bool.optional(),
  }),
  response: z.array(Obj),
  handler: async (a, c) => ({
    __page: true,
    data: await R.listRequisitions(a, c.query),
    next_cursor: null,
  }),
});
r({
  method: "POST",
  path: "/requisitions",
  operationId: "createRequisition",
  summary: "Raise a requisition (optionally submit it for approval)",
  tag: "Requisitions",
  scope: "write",
  body: R.RequisitionInput.and(z.object({ submit: z.boolean().default(false) })),
  handler: async (a, c) => ({
    ...(await R.createRequisition(a, c.body, { submit: c.body.submit })),
  }),
});
r({
  method: "GET",
  path: "/requisitions/{id}",
  operationId: "getRequisition",
  summary: "One requisition with its approval steps",
  tag: "Requisitions",
  scope: "read",
  handler: (a, c) => R.get(a, idParam(c)),
});
r({
  method: "POST",
  path: "/requisitions/{id}/submit",
  operationId: "submitRequisition",
  summary: "Send a requisition for approval",
  tag: "Requisitions",
  scope: "write",
  body: z.object({}).optional(),
  handler: (a, c) => R.submitRequisition(a, idParam(c)),
});
r({
  method: "POST",
  path: "/requisitions/{id}/decision",
  operationId: "decideRequisition",
  summary: "Approve or reject the current step",
  tag: "Requisitions",
  scope: "write",
  body: z.object({
    decision: z.enum(["approve", "reject"]),
    comment: z.string().max(2000).optional(),
  }),
  handler: (a, c) => R.decideRequisition(a, idParam(c), c.body.decision, c.body.comment),
});
r({
  method: "POST",
  path: "/requisitions/{id}/cancel",
  operationId: "cancelRequisition",
  summary: "Cancel a requisition",
  tag: "Requisitions",
  scope: "write",
  body: z.object({}).optional(),
  handler: (a, c) => R.cancelRequisition(a, idParam(c)),
});

// ---- jobs -------------------------------------------------------------------------------------------------------------------------
r({
  method: "GET",
  path: "/pipeline-templates",
  operationId: "pipelineTemplates",
  summary: "Stage templates per job family and message templates",
  tag: "Jobs",
  scope: "read",
  handler: async () => ({ templates: PIPELINE_TEMPLATES, message_templates: MESSAGE_TEMPLATES }),
});
r({
  method: "GET",
  path: "/jobs",
  operationId: "listJobs",
  summary: "Jobs you can see",
  tag: "Jobs",
  scope: "read",
  list: true,
  query: z.object({
    status: z.string().optional(),
    q: z.string().max(100).optional(),
    templates: bool.optional(),
    mine: bool.optional(),
  }),
  response: z.array(Obj),
  handler: async (a, c) => ({
    __page: true,
    data: await J.listJobs(a, c.query),
    next_cursor: null,
  }),
});
r({
  method: "POST",
  path: "/jobs",
  operationId: "createJob",
  summary: "Create a job (stages come from the pipeline template)",
  tag: "Jobs",
  scope: "write",
  body: J.JobInput,
  handler: async (a, c) => ({ ...(await J.createJob(a, c.body)) }),
});
r({
  method: "GET",
  path: "/jobs/{id}",
  operationId: "getJob",
  summary: "One job with stages, scorecards and team",
  tag: "Jobs",
  scope: "read",
  handler: (a, c) => J.getJob(a, idParam(c)),
});
r({
  method: "PATCH",
  path: "/jobs/{id}",
  operationId: "updateJob",
  summary: "Edit a job",
  tag: "Jobs",
  scope: "write",
  body: J.JobPatch,
  handler: (a, c) => J.updateJob(a, idParam(c), c.body),
});
r({
  method: "POST",
  path: "/jobs/{id}/actions",
  operationId: "jobAction",
  summary: "Publish, hold, close, archive or reopen a job",
  tag: "Jobs",
  scope: "write",
  body: z.object({
    action: z.enum(["publish", "hold", "close", "archive", "reopen"]),
    reason: z.string().max(500).optional(),
  }),
  handler: (a, c) => J.jobAction(a, idParam(c), c.body.action, c.body.reason),
});
r({
  method: "POST",
  path: "/jobs/{id}/clone",
  operationId: "cloneJob",
  summary: "Clone a job, or save it as a template",
  tag: "Jobs",
  scope: "write",
  body: z.object({
    title: z.string().max(160).optional(),
    as_template: z.boolean().default(false),
    template_name: z.string().max(100).optional(),
  }),
  handler: (a, c) =>
    J.cloneJob(a, idParam(c), {
      title: c.body.title,
      asTemplate: c.body.as_template,
      templateName: c.body.template_name,
    }),
});
r({
  method: "POST",
  path: "/jobs/{id}/approve-description",
  operationId: "approveJobDescription",
  summary: "A person approves the job description",
  tag: "Jobs",
  scope: "write",
  body: z.object({}).optional(),
  handler: (a, c) => J.approveDescription(a, idParam(c)),
});
r({
  method: "POST",
  path: "/jobs/{id}/description-draft",
  operationId: "draftJobDescription",
  summary:
    "AI drafts a job description, social posts and screening criteria. A person edits and approves.",
  tag: "Jobs",
  scope: "write",
  body: z.object({
    notes: z.string().min(2).max(4000),
    skills: z.array(z.string().max(60)).max(30).optional(),
  }),
  handler: (a, c) => J.draftDescription(a, idParam(c), c.body),
});
r({
  method: "PUT",
  path: "/jobs/{id}/stages",
  operationId: "setJobStages",
  summary: "Replace the stages of a job (names, order, SLA, required scorecard)",
  tag: "Jobs",
  scope: "write",
  body: z.object({ stages: z.array(J.StageInput) }),
  handler: (a, c) => J.setStages(a, idParam(c), c.body.stages),
});
r({
  method: "PUT",
  path: "/jobs/{id}/stages/{stageId}/scorecard",
  operationId: "setStageScorecard",
  summary: "Set the scorecard of a stage",
  tag: "Jobs",
  scope: "write",
  body: z.object({ name: z.string().max(100).optional(), criteria: z.array(J.CriterionInput) }),
  handler: (a, c) => J.setScorecard(a, idParam(c), c.params.stageId, c.body),
});
r({
  method: "PUT",
  path: "/jobs/{id}/team",
  operationId: "setJobTeam",
  summary: "Set the hiring team",
  tag: "Jobs",
  scope: "write",
  body: z.object({
    members: z.array(
      z.object({
        user_id: z.string().uuid(),
        role: z.enum(["recruiter", "hiring_manager", "panel", "coordinator", "agency"]),
      }),
    ),
  }),
  handler: (a, c) =>
    J.setTeam(
      a,
      idParam(c),
      c.body.members.map((m: any) => ({ userId: m.user_id, role: m.role })),
    ),
});
r({
  method: "PUT",
  path: "/jobs/{id}/criteria",
  operationId: "setJobCriteria",
  summary: "Save a new version of the screening criteria",
  tag: "Jobs",
  scope: "write",
  body: z.object({
    criteria: z
      .array(
        z.object({
          key: z.string().max(40).optional(),
          label: z.string().min(1).max(200),
          weight: z.number().min(0).max(10).default(1),
          must: z.boolean().default(false),
        }),
      )
      .min(1)
      .max(20),
    knockouts: z.array(Obj).max(10).optional(),
    approve: z.boolean().default(false),
  }),
  handler: (a, c) =>
    J.setCriteria(a, idParam(c), c.body, { viaSession: c.auth.keyId.startsWith("session") }),
});
r({
  method: "GET",
  path: "/jobs/{id}/pipeline",
  operationId: "jobPipeline",
  summary: "Stages plus every card of a job (board and table), up to 5,000",
  tag: "Pipeline",
  scope: "read",
  query: z.object({ status: z.string().optional() }),
  handler: (a, c) => A.pipelineForJob(a, idParam(c), c.query),
});

// ---- candidates -------------------------------------------------------------------------------------------------------------------
r({
  method: "GET",
  path: "/candidates",
  operationId: "listCandidates",
  summary: "Search and filter candidates",
  tag: "Candidates",
  scope: "read",
  list: true,
  query: page.extend({
    q: z.string().max(100).optional(),
    job_id: z.string().uuid().optional(),
    status: z.string().optional(),
    tag: z.string().optional(),
    pool_id: z.string().uuid().optional(),
    source: z.string().optional(),
    city: z.string().optional(),
    skill: z.string().optional(),
    min_exp_months: z.coerce.number().int().optional(),
    max_exp_months: z.coerce.number().int().optional(),
    owner_id: z.string().uuid().optional(),
    has_application: bool.optional(),
  }),
  response: z.array(Obj),
  handler: async (a, c) => pg(await C.listCandidates(a, c.query)),
});
r({
  method: "POST",
  path: "/candidates",
  operationId: "createCandidate",
  summary: "Add a candidate (409 with the matches when the email or phone already exists)",
  tag: "Candidates",
  scope: "write",
  body: C.CandidateInput,
  handler: async (a, c) => created(await C.createCandidate(a, c.body)),
});
r({
  method: "GET",
  path: "/candidates/{id}",
  operationId: "getCandidate",
  summary: "Candidate 360: profile, applications, files, consent, duplicate warnings",
  tag: "Candidates",
  scope: "read",
  handler: (a, c) => C.getCandidate(a, idParam(c)),
});
r({
  method: "PATCH",
  path: "/candidates/{id}",
  operationId: "updateCandidate",
  summary: "Edit a candidate",
  tag: "Candidates",
  scope: "write",
  body: C.CandidatePatch,
  handler: (a, c) => C.updateCandidate(a, idParam(c), c.body),
});
r({
  method: "GET",
  path: "/candidates/{id}/timeline",
  operationId: "candidateTimeline",
  summary: "Every touch, newest first",
  tag: "Candidates",
  scope: "read",
  response: z.array(Obj),
  handler: async (a, c) => A.applicationTimeline(a, idParam(c)),
});
r({
  method: "GET",
  path: "/candidates/{id}/similar",
  operationId: "similarCandidates",
  summary: "Candidates with overlapping skills",
  tag: "Candidates",
  scope: "read",
  response: z.array(Obj),
  handler: (a, c) => C.similarCandidates(a, idParam(c)),
});
r({
  method: "GET",
  path: "/candidates/{id}/notes",
  operationId: "listNotes",
  summary: "Notes you may read",
  tag: "Notes",
  scope: "read",
  response: z.array(Obj),
  handler: (a, c) => CRM.listNotes(a, idParam(c)),
});
r({
  method: "POST",
  path: "/candidates/{id}/notes",
  operationId: "addNote",
  summary: "Add a note (mentions notify the people)",
  tag: "Notes",
  scope: "write",
  body: CRM.NoteInput,
  handler: (a, c) => CRM.addNote(a, idParam(c), c.body),
});
r({
  method: "POST",
  path: "/candidates/{id}/tags",
  operationId: "addCandidateTag",
  summary: "Tag a candidate",
  tag: "Tags",
  scope: "write",
  body: z.object({ name: z.string().min(1).max(40) }),
  handler: (a, c) => CRM.addTag(a, idParam(c), c.body.name),
});
r({
  method: "DELETE",
  path: "/candidates/{id}/tags/{name}",
  operationId: "removeCandidateTag",
  summary: "Remove a tag from a candidate",
  tag: "Tags",
  scope: "write",
  handler: (a, c) => CRM.removeTag(a, idParam(c), c.params.name),
});
r({
  method: "POST",
  path: "/candidates/{id}/files",
  operationId: "addCandidateFile",
  summary: "Attach a file (base64, up to 8 MB)",
  tag: "Candidates",
  scope: "write",
  body: z.object({
    name: z.string().min(1).max(200),
    kind: z.string().max(30).optional(),
    mime: z.string().max(100).optional(),
    content_base64: z.string().optional(),
    parsed_text: z.string().max(200000).optional(),
  }),
  handler: (a, c) =>
    C.addFile(a, idParam(c), {
      name: c.body.name,
      kind: c.body.kind,
      mime: c.body.mime,
      contentBase64: c.body.content_base64,
      parsedText: c.body.parsed_text,
    }),
});
r({
  method: "POST",
  path: "/candidates/{id}/consents",
  operationId: "setConsent",
  summary: "Record consent given or withdrawn",
  tag: "Candidates",
  scope: "write",
  body: z.object({
    purpose: z.string().min(1).max(40),
    given: z.boolean(),
    channel: z.string().max(30).optional(),
    text_version: z.string().max(40).optional(),
  }),
  handler: (a, c) =>
    C.setConsent(a, idParam(c), {
      purpose: c.body.purpose,
      given: c.body.given,
      channel: c.body.channel,
      textVersion: c.body.text_version,
    }),
});

// ---- applications -----------------------------------------------------------------------------------------------------------------
r({
  method: "GET",
  path: "/rejection-reasons",
  operationId: "rejectionReasons",
  summary: "Reject and withdraw reasons",
  tag: "Applications",
  scope: "read",
  query: z.object({ kind: z.enum(["reject", "withdraw"]).optional() }),
  response: z.array(Obj),
  handler: (a, c) => A.listReasons(a, c.query.kind),
});
r({
  method: "GET",
  path: "/applications",
  operationId: "listApplications",
  summary: "Applications with candidate card fields",
  tag: "Applications",
  scope: "read",
  list: true,
  query: page.extend({
    job_id: z.string().uuid().optional(),
    stage_id: z.string().uuid().optional(),
    candidate_id: z.string().uuid().optional(),
    status: z.string().optional(),
    q: z.string().max(100).optional(),
    min_score: z.coerce.number().optional(),
    source: z.string().optional(),
    tag: z.string().optional(),
  }),
  response: z.array(Obj),
  handler: async (a, c) =>
    pg(
      await A.queryApplications(a, {
        jobId: c.query.job_id,
        stageId: c.query.stage_id,
        candidateId: c.query.candidate_id,
        status: c.query.status,
        q: c.query.q,
        minScore: c.query.min_score,
        source: c.query.source,
        tag: c.query.tag,
        limit: c.query.limit,
        afterId: c.query.cursor ? (await import("./limits")).decodeCursor(c.query.cursor) : null,
      }),
    ),
});
r({
  method: "POST",
  path: "/applications",
  operationId: "createApplication",
  summary: "Put a candidate into a job (first stage)",
  tag: "Applications",
  scope: "write",
  body: z.object({
    candidate_id: z.string().uuid(),
    job_id: z.string().uuid(),
    answers: z.array(Obj).optional(),
  }),
  handler: async (a, c) =>
    created(
      await A.addApplication(a, {
        candidateId: c.body.candidate_id,
        jobId: c.body.job_id,
        answers: c.body.answers,
      }),
    ),
});
r({
  method: "POST",
  path: "/applications/bulk-move",
  operationId: "bulkMoveApplications",
  summary: "Move up to 500 applications to a stage",
  tag: "Applications",
  scope: "write",
  body: z.object({
    ids: z.array(z.string().uuid()).min(1).max(500),
    stage_id: z.string().uuid(),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) => A.bulkMove(a, c.body.ids, c.body.stage_id, { dryRun: c.body.dry_run }),
});
r({
  method: "POST",
  path: "/applications/bulk-reject",
  operationId: "bulkRejectApplications",
  summary: "Reject up to 500 applications with one reason",
  tag: "Applications",
  scope: "write",
  body: z.object({
    ids: z.array(z.string().uuid()).min(1).max(500),
    reason_id: z.string().uuid(),
    note: z.string().max(1000).optional(),
    template: z.string().optional(),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) =>
    A.bulkReject(
      a,
      c.body.ids,
      { reasonId: c.body.reason_id, note: c.body.note, template: c.body.template },
      c.body.dry_run,
    ),
});
r({
  method: "POST",
  path: "/applications/{id}/move",
  operationId: "moveApplication",
  summary: "Move to a stage (stage rules apply)",
  tag: "Applications",
  scope: "write",
  body: z.object({
    stage_id: z.string().uuid(),
    dry_run: z.boolean().default(false),
    override_reason: z.string().max(500).optional(),
  }),
  handler: (a, c) =>
    A.moveApplication(a, idParam(c), c.body.stage_id, {
      dryRun: c.body.dry_run,
      override: c.body.override_reason,
    }),
});
const closeBody = z.object({
  reason_id: z.string().uuid(),
  note: z.string().max(1000).optional(),
  template: z.string().optional(),
  dry_run: z.boolean().default(false),
});
r({
  method: "POST",
  path: "/applications/{id}/reject",
  operationId: "rejectApplication",
  summary: "Reject with a reason (and an optional template message stub)",
  tag: "Applications",
  scope: "write",
  body: closeBody,
  handler: (a, c) =>
    A.rejectApplication(
      a,
      idParam(c),
      { reasonId: c.body.reason_id, note: c.body.note, template: c.body.template },
      c.body.dry_run,
    ),
});
r({
  method: "POST",
  path: "/applications/{id}/withdraw",
  operationId: "withdrawApplication",
  summary: "Record that the candidate withdrew",
  tag: "Applications",
  scope: "write",
  body: closeBody,
  handler: (a, c) =>
    A.withdrawApplication(
      a,
      idParam(c),
      { reasonId: c.body.reason_id, note: c.body.note, template: c.body.template },
      c.body.dry_run,
    ),
});
r({
  method: "POST",
  path: "/applications/{id}/reopen",
  operationId: "reopenApplication",
  summary:
    "Reopen a rejected or withdrawn application, or undo a hire (recruiter or Magnet Admin, reason required)",
  tag: "Applications",
  scope: "write",
  body: z.object({
    stage_id: z.string().uuid().optional(),
    reason: z.string().max(500).optional(),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) =>
    A.reopenApplication(a, idParam(c), {
      stageId: c.body.stage_id,
      reason: c.body.reason,
      dryRun: c.body.dry_run,
    }),
});
r({
  method: "POST",
  path: "/applications/{id}/scorecards",
  operationId: "submitScorecard",
  summary: "Submit a scorecard for the current stage",
  tag: "Applications",
  scope: "write",
  body: A.ScorecardInput,
  handler: (a, c) => A.submitScorecard(a, idParam(c), c.body),
});
r({
  method: "POST",
  path: "/applications/{id}/assign",
  operationId: "assignApplication",
  summary: "Assign or unassign an interviewer",
  tag: "Applications",
  scope: "write",
  body: z.object({ user_id: z.string().uuid(), assigned: z.boolean().default(true) }),
  handler: (a, c) => A.assignApplication(a, idParam(c), c.body.user_id, c.body.assigned),
});
r({
  method: "GET",
  path: "/applications/{id}/ai",
  operationId: "applicationAiPanel",
  summary: "Match score with evidence, fit and the suggested next action",
  tag: "Applications",
  scope: "read",
  handler: (a, c) => AI.aiPanel(a, idParam(c)),
});
r({
  method: "POST",
  path: "/applications/{id}/ai/score",
  operationId: "scoreApplication",
  summary: "Run the match score now (a person still decides)",
  tag: "Applications",
  scope: "write",
  body: z.object({}).optional(),
  handler: (a, c) => AI.runMatch(a, idParam(c)),
});

// ---- pools, tags, tasks, views, sources, home --------------------------------------------------------------------------------------
r({
  method: "GET",
  path: "/pools",
  operationId: "listPools",
  summary: "Talent pools",
  tag: "Talent pools",
  scope: "read",
  response: z.array(Obj),
  handler: (a) => CRM.listPools(a),
});
r({
  method: "POST",
  path: "/pools",
  operationId: "createPool",
  summary: "Create a talent pool",
  tag: "Talent pools",
  scope: "write",
  body: z.object({
    name: z.string().min(2).max(80),
    description: z.string().max(500).optional(),
    kind: z.enum(CRM.POOL_KINDS).optional(),
  }),
  handler: async (a, c) => created(await CRM.createPool(a, c.body)),
});
r({
  method: "GET",
  path: "/pools/{id}",
  operationId: "getPool",
  summary: "A pool with its members",
  tag: "Talent pools",
  scope: "read",
  handler: (a, c) => CRM.getPool(a, idParam(c)),
});
r({
  method: "POST",
  path: "/pools/{id}/members",
  operationId: "addPoolMember",
  summary: "Add a candidate to a pool",
  tag: "Talent pools",
  scope: "write",
  body: z.object({ candidate_id: z.string().uuid(), note: z.string().max(500).optional() }),
  handler: (a, c) => CRM.addToPool(a, idParam(c), c.body.candidate_id, c.body.note),
});
r({
  method: "DELETE",
  path: "/pools/{id}/members/{candidateId}",
  operationId: "removePoolMember",
  summary: "Remove a candidate from a pool",
  tag: "Talent pools",
  scope: "write",
  handler: (a, c) => CRM.removeFromPool(a, idParam(c), c.params.candidateId),
});
r({
  method: "GET",
  path: "/tags",
  operationId: "listTags",
  summary: "Tags with counts",
  tag: "Tags",
  scope: "read",
  response: z.array(Obj),
  handler: (a) => CRM.listTags(a),
});
r({
  method: "POST",
  path: "/tags",
  operationId: "createTag",
  summary: "Create a tag",
  tag: "Tags",
  scope: "write",
  body: z.object({ name: z.string().min(1).max(40), color: z.string().optional() }),
  handler: async (a, c) => created(await CRM.createTag(a, c.body.name, c.body.color)),
});
r({
  method: "DELETE",
  path: "/tags/{id}",
  operationId: "deleteTag",
  summary: "Delete a tag everywhere",
  tag: "Tags",
  scope: "write",
  handler: (a, c) => CRM.deleteTag(a, idParam(c)),
});
r({
  method: "GET",
  path: "/tasks",
  operationId: "listTasks",
  summary: "Tasks (yours by default)",
  tag: "Tasks",
  scope: "read",
  query: z.object({
    status: z.string().optional(),
    mine: bool.optional(),
    candidate_id: z.string().uuid().optional(),
  }),
  response: z.array(Obj),
  handler: (a, c) =>
    CRM.listTasks(a, {
      status: c.query.status,
      mine: c.query.mine,
      candidateId: c.query.candidate_id,
    }),
});
r({
  method: "POST",
  path: "/tasks",
  operationId: "createTask",
  summary: "Create a task",
  tag: "Tasks",
  scope: "write",
  body: z.object({
    title: z.string().min(2).max(200),
    candidate_id: z.string().uuid().optional(),
    application_id: z.string().uuid().optional(),
    job_id: z.string().uuid().optional(),
    assignee_id: z.string().uuid().optional(),
    due_at: z.string().datetime().optional(),
  }),
  handler: async (a, c) =>
    created(
      await CRM.createTask(a, {
        title: c.body.title,
        candidateId: c.body.candidate_id,
        applicationId: c.body.application_id,
        jobId: c.body.job_id,
        assigneeId: c.body.assignee_id,
        dueAt: c.body.due_at,
      }),
    ),
});
r({
  method: "POST",
  path: "/tasks/{id}/complete",
  operationId: "completeTask",
  summary: "Mark a task done (or open again)",
  tag: "Tasks",
  scope: "write",
  body: z.object({ done: z.boolean().default(true) }),
  handler: (a, c) => CRM.completeTask(a, idParam(c), c.body.done),
});
r({
  method: "GET",
  path: "/views",
  operationId: "listViews",
  summary: "Saved views",
  tag: "Views",
  scope: "read",
  query: z.object({
    scope: z.enum(["pipeline", "candidates"]),
    job_id: z.string().uuid().optional(),
  }),
  response: z.array(Obj),
  handler: (a, c) => CRM.listViews(a, c.query.scope, c.query.job_id),
});
r({
  method: "POST",
  path: "/views",
  operationId: "saveView",
  summary: "Save a view",
  tag: "Views",
  scope: "write",
  body: z.object({
    scope: z.enum(["pipeline", "candidates"]),
    name: z.string().min(1).max(60),
    job_id: z.string().uuid().optional(),
    config: Obj,
    shared: z.boolean().default(false),
  }),
  handler: async (a, c) =>
    created(
      await CRM.saveView(a, {
        scope: c.body.scope,
        name: c.body.name,
        jobId: c.body.job_id,
        config: c.body.config,
        shared: c.body.shared,
      }),
    ),
});
r({
  method: "DELETE",
  path: "/views/{id}",
  operationId: "deleteView",
  summary: "Delete one of your views",
  tag: "Views",
  scope: "write",
  handler: (a, c) => CRM.deleteView(a, idParam(c)),
});
r({
  method: "GET",
  path: "/sources",
  operationId: "listSources",
  summary: "Candidate sources",
  tag: "Sources",
  scope: "read",
  response: z.array(Obj),
  handler: (a) => CRM.listSources(a),
});
r({
  method: "GET",
  path: "/home-counts",
  operationId: "homeCounts",
  summary: "Numbers for the Home page",
  tag: "Account",
  scope: "read",
  handler: (a) => CRM.homeNumbers(a),
});
void Any;

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Phase 3 part B resources: question bank, tests, invites, results and grading, Candidate 360 results.
 * Thin: validation here, rules in src/server/assessments. Docs: docs/ASSESSMENTS.md, docs/mcp-tools/assessments.md.
 * Roles: see assessments.* capabilities in src/lib/roles.ts. Approving AI drafted questions and the move-forward-by-score switch need the web session.
 */
import { z } from "zod";
import { actorFromAuth } from "../ats/actor";
import type { Actor } from "../ats/ctx";
import {
  AssessmentInput,
  AssessmentPatch,
  createAssessment,
  draftQuestionsFromJob,
  getAssessment,
  listAssessments,
  previewAssessment,
  setAssessmentStatus,
  setAutoAdvance,
  updateAssessment,
} from "../assessments/builder";
import { regrade, overrideGrade } from "../assessments/grading";
import { clientIp } from "../api/http";
import {
  InviteInput,
  createInvites,
  listInvites,
  resendInvite,
  revokeInvite,
} from "../assessments/invites";
import {
  JsonImport,
  QuestionInput,
  QuestionPatch,
  approveQuestion,
  createQuestion,
  exportQuestions,
  getQuestion,
  importQuestionsCsv,
  importQuestionsJson,
  listQuestions,
  updateQuestion,
} from "../assessments/questions";
import {
  applicationAssessments,
  attemptReview,
  compareAttempts,
  resultsBoard,
} from "../assessments/results";
import { StageRuleInput, setStageRule } from "../assessments/stage-rule";
import { defineRoute, type RouteContext } from "./router";

const Obj = z.record(z.string(), z.unknown());
const isSession = (ctx: RouteContext<any, any>) => ctx.auth.keyId.startsWith("session");
const actor = (ctx: RouteContext<any, any>): Actor =>
  actorFromAuth(
    ctx.db,
    ctx.auth,
    isSession(ctx) ? "web" : "api",
    clientIp(ctx.request) ?? undefined,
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
    tag: "Assessments",
    response: d.response ?? Obj,
    async handler(ctx) {
      const out = await d.handler(actor(ctx), ctx);
      if (out && typeof out === "object" && "__created" in out)
        return { status: 201, data: out.data };
      return { data: out };
    },
  } as Def);
const created = (data: unknown) => ({ __created: true, data });
const dry = z.object({ dry_run: z.boolean().default(false) });
const dryBody = dry.default({ dry_run: false });

// ---- question bank ------------------------------------------------------------------------------------------------------------
const QList = z.object({
  q: z.string().max(100).optional(),
  type: z.string().max(30).optional(),
  tag: z.string().max(40).optional(),
  difficulty: z.enum(["easy", "medium", "hard"]).optional(),
  status: z.enum(["active", "draft", "archived"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
r({
  method: "GET",
  path: "/assessments/questions",
  operationId: "listQuestions",
  summary:
    "Question bank: filter by text, type, tag, difficulty and status (active, draft, archived)",
  scope: "read",
  query: QList,
  handler: (a, c) => listQuestions(a, c.query),
});
r({
  method: "POST",
  path: "/assessments/questions",
  operationId: "createQuestion",
  summary:
    "Add a question (multiple choice, situational, short, long, case study, typing, coding, whiteboard, Figma link, file upload, video, audio, take-home). dry_run validates only",
  scope: "write",
  body: QuestionInput.and(dry),
  handler: async (a, c) => {
    const { dry_run, ...q } = c.body;
    return created(await createQuestion(a, q, { dryRun: dry_run }));
  },
});
r({
  method: "GET",
  path: "/assessments/questions/export",
  operationId: "exportQuestions",
  summary:
    "Export the bank as JSON (all types, can be imported again) or CSV (choice, situational, short, long and typing questions)",
  scope: "read",
  query: QList.pick({ type: true, tag: true, difficulty: true, status: true }).extend({
    format: z.enum(["json", "csv"]).default("json"),
  }),
  handler: (a, c) => exportQuestions(a, c.query, c.query.format),
});
r({
  method: "POST",
  path: "/assessments/questions/import",
  operationId: "importQuestions",
  summary:
    "Import questions from CSV text (`csv`) or from exported JSON (`questions`). Up to 500 at a time; bad rows are reported, good rows saved. dry_run only checks",
  scope: "write",
  body: z
    .object({
      csv: z.string().max(2_000_000).optional(),
      questions: JsonImport.shape.questions.optional(),
      dry_run: z.boolean().default(false),
    })
    .refine((b) => !!b.csv !== !!b.questions, "Send either csv or questions"),
  handler: async (a, c) =>
    c.body.csv
      ? importQuestionsCsv(a, c.body.csv, { dryRun: c.body.dry_run })
      : importQuestionsJson(a, { questions: c.body.questions! }, { dryRun: c.body.dry_run }),
});
r({
  method: "POST",
  path: "/jobs/{id}/assessments/draft-questions",
  operationId: "draftQuestions",
  summary:
    "AI drafts questions from the job's approved rubric (question_draft task). They are saved as drafts and need a person to approve each in the web app",
  scope: "write",
  body: z.object({
    count: z.number().int().min(1).max(10).default(5),
    types: z.array(z.string()).max(5).default(["mcq_single"]),
    difficulty: z.enum(["easy", "medium", "hard"]).default("medium"),
    dry_run: z.boolean().default(false),
  }),
  handler: async (a, c) =>
    created(
      await draftQuestionsFromJob(
        a,
        c.params.id,
        { count: c.body.count, types: c.body.types, difficulty: c.body.difficulty },
        { dryRun: c.body.dry_run },
      ),
    ),
});
r({
  method: "GET",
  path: "/assessments/questions/{id}",
  operationId: "getQuestion",
  summary: "One question with its versions (the answer key only for people who manage tests)",
  scope: "read",
  handler: (a, c) => getQuestion(a, c.params.id),
});
r({
  method: "PATCH",
  path: "/assessments/questions/{id}",
  operationId: "updateQuestion",
  summary:
    "Change a question. Changing content or key makes a new version; tests already taken keep the version the candidate saw",
  scope: "write",
  body: QuestionPatch.and(dry),
  handler: (a, c) => {
    const { dry_run, ...p } = c.body;
    return updateQuestion(a, c.params.id, p, { dryRun: dry_run });
  },
});
r({
  method: "POST",
  path: "/assessments/questions/{id}/approve",
  operationId: "approveQuestion",
  summary: "Approve an AI drafted question so tests can use it. Web app only (a person clicks)",
  scope: "write",
  body: dryBody,
  handler: (a, c) =>
    approveQuestion(a, c.params.id, { viaSession: isSession(c), dryRun: c.body.dry_run }),
});

// ---- tests --------------------------------------------------------------------------------------------------------------------
r({
  method: "GET",
  path: "/assessments",
  operationId: "listAssessments",
  summary: "Tests with invited and completed counts",
  scope: "read",
  query: z.object({
    job_id: z.string().uuid().optional(),
    status: z.enum(["draft", "published", "archived"]).optional(),
  }),
  handler: async (a, c) => ({ assessments: await listAssessments(a, c.query) }),
});
r({
  method: "POST",
  path: "/assessments",
  operationId: "createAssessment",
  summary:
    "Create a test: sections with fixed questions or random draws (tags, difficulty, types), timers, pass mark, negative marking, integrity signals. dry_run validates only",
  scope: "write",
  body: AssessmentInput.and(dry),
  handler: async (a, c) => {
    const { dry_run, ...i } = c.body;
    return created(await createAssessment(a, i, { dryRun: dry_run }));
  },
});
r({
  method: "GET",
  path: "/assessments/{id}",
  operationId: "getAssessment",
  summary:
    "One test with question count, maximum points and anything that stops it being published",
  scope: "read",
  handler: (a, c) => getAssessment(a, c.params.id),
});
r({
  method: "PATCH",
  path: "/assessments/{id}",
  operationId: "updateAssessment",
  summary: "Change a test. Attempts already started keep the questions they were given",
  scope: "write",
  body: AssessmentPatch.and(dry),
  handler: (a, c) => {
    const { dry_run, ...p } = c.body;
    return updateAssessment(a, c.params.id, p, { dryRun: dry_run });
  },
});
r({
  method: "POST",
  path: "/assessments/{id}/status",
  operationId: "setAssessmentStatus",
  summary:
    "Publish, move back to draft, or archive a test. Publishing checks that every question pool can fill its draws",
  scope: "write",
  body: z.object({
    status: z.enum(["published", "draft", "archived"]),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) => setAssessmentStatus(a, c.params.id, c.body.status, { dryRun: c.body.dry_run }),
});
r({
  method: "GET",
  path: "/assessments/{id}/preview",
  operationId: "previewAssessment",
  summary: "What a candidate would see (one random draw). Nothing is saved",
  scope: "read",
  handler: (a, c) => previewAssessment(a, c.params.id),
});
r({
  method: "PUT",
  path: "/assessments/{id}/stage-rule",
  operationId: "setAssessmentStageRule",
  summary:
    "Attach the test to a stage of its job: invite on entering the stage and/or finish it before moving on. stage_id null removes the rule. Nothing is rejected by it",
  scope: "write",
  body: StageRuleInput.and(dry),
  handler: (a, c) => {
    const { dry_run, ...p } = c.body;
    return setStageRule(a, c.params.id, p, { dryRun: dry_run });
  },
});
r({
  method: "PUT",
  path: "/assessments/{id}/auto-advance",
  operationId: "setAssessmentAutoAdvance",
  summary:
    "Owner switch (off by default): move a candidate to a chosen stage when the score reaches a percent. Never rejects. Magnet Admin, web app only",
  scope: "write",
  body: z.object({
    enabled: z.boolean(),
    min_percent: z.number().min(0).max(100).optional(),
    to_stage_id: z.string().uuid().optional(),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) => {
    const { dry_run, ...p } = c.body;
    return setAutoAdvance(a, c.params.id, p, { viaSession: isSession(c), dryRun: dry_run });
  },
});

// ---- invites ------------------------------------------------------------------------------------------------------------------
r({
  method: "POST",
  path: "/assessments/{id}/invites",
  operationId: "inviteToAssessment",
  summary:
    "Invite applications (bulk) by link, email or WhatsApp. Each link is single use per candidate and expires. extra_time_pct is the accessibility setting. dry_run lists who would be invited",
  scope: "write",
  body: InviteInput.and(dry),
  handler: async (a, c) => {
    const { dry_run, ...i } = c.body;
    return created(await createInvites(a, c.params.id, i, { dryRun: dry_run }));
  },
});
r({
  method: "GET",
  path: "/assessments/{id}/invites",
  operationId: "listAssessmentInvites",
  summary: "Invites of a test with status, expiry, reminders and score. Blind mode shows an alias",
  scope: "read",
  handler: async (a, c) => ({ invites: await listInvites(a, c.params.id) }),
});
r({
  method: "POST",
  path: "/assessment-invites/{id}/revoke",
  operationId: "revokeAssessmentInvite",
  summary: "Cancel an invite; the link stops working",
  scope: "write",
  handler: (a, c) => revokeInvite(a, c.params.id),
});
r({
  method: "POST",
  path: "/assessment-invites/{id}/resend",
  operationId: "resendAssessmentInvite",
  summary: "Send the same link again",
  scope: "write",
  body: dryBody,
  handler: (a, c) => resendInvite(a, c.params.id, { dryRun: c.body.dry_run }),
});

// ---- results and grading ------------------------------------------------------------------------------------------------------
r({
  method: "GET",
  path: "/assessments/{id}/results",
  operationId: "assessmentResults",
  summary:
    "Results board: every invited person, status, score, pass, answers waiting for a person and integrity signals (signals, never a verdict)",
  scope: "read",
  handler: (a, c) => resultsBoard(a, c.params.id),
});
r({
  method: "GET",
  path: "/assessment-attempts/{id}",
  operationId: "reviewAttempt",
  summary:
    "One attempt: every answer with the key, AI grading suggestions with evidence, code runs, timing and integrity signals",
  scope: "read",
  handler: (a, c) => attemptReview(a, c.params.id),
});
r({
  method: "POST",
  path: "/assessment-attempts/compare",
  operationId: "compareAttempts",
  summary: "Put 2 to 4 attempts of the same test side by side",
  scope: "read",
  body: z.object({ attempt_ids: z.array(z.string().uuid()).min(2).max(4) }),
  handler: (a, c) => compareAttempts(a, c.body.attempt_ids),
});
r({
  method: "POST",
  path: "/assessment-attempts/{id}/regrade",
  operationId: "regradeAttempt",
  summary:
    "Run automatic and AI grading again (for example after the code runner came back). A person's scores are kept",
  scope: "write",
  body: dryBody,
  handler: (a, c) => regrade(a, c.params.id, { dryRun: c.body.dry_run }),
});
r({
  method: "PUT",
  path: "/assessment-answers/{id}/grade",
  operationId: "gradeAnswer",
  summary:
    "A person sets or confirms the score of one answer (AI only suggests). Audited with before, after and the note",
  scope: "write",
  body: z.object({
    score: z.number(),
    note: z.string().max(1000).optional(),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) =>
    overrideGrade(
      a,
      c.params.id,
      { score: c.body.score, note: c.body.note },
      { dryRun: c.body.dry_run, viaSession: isSession(c) },
    ),
});
r({
  method: "GET",
  path: "/applications/{id}/assessments",
  operationId: "applicationAssessments",
  summary: "Test results for one application (Candidate 360)",
  scope: "read",
  handler: async (a, c) => ({ assessments: await applicationAssessments(a, c.params.id) }),
});

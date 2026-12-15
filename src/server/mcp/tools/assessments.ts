/* eslint-disable @typescript-eslint/no-explicit-any */
/** Phase 3 part B MCP tools: question bank, tests, invites, results, grading. Docs: docs/mcp-tools/assessments.md. Writes take dry_run (default true). */
import { z } from "zod";
import { actorFromAuth } from "../../ats/actor";
import type { Actor } from "../../ats/ctx";
import {
  AssessmentInput,
  AssessmentPatch,
  createAssessment,
  draftQuestionsFromJob,
  getAssessment,
  listAssessments,
  previewAssessment,
  setAssessmentStatus,
  updateAssessment,
} from "../../assessments/builder";
import { overrideGrade, regrade } from "../../assessments/grading";
import {
  InviteInput,
  createInvites,
  listInvites,
  resendInvite,
  revokeInvite,
} from "../../assessments/invites";
import {
  JsonImport,
  QuestionInput,
  QuestionPatch,
  createQuestion,
  exportQuestions,
  getQuestion,
  importQuestionsCsv,
  importQuestionsJson,
  listQuestions,
  updateQuestion,
} from "../../assessments/questions";
import {
  applicationAssessments,
  attemptReview,
  compareAttempts,
  resultsBoard,
} from "../../assessments/results";
import { StageRuleInput, setStageRule } from "../../assessments/stage-rule";
import { registerMcpTool, SCOPE_READ, SCOPE_WRITE, type ToolContext } from "../registry";

const dry_run = z
  .boolean()
  .default(true)
  .describe("true (default) only shows what would happen; set false to do it");
const uuid = z.string().uuid();
const GROUP = "assessments";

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
function write<S extends z.ZodRawShape>(d: {
  name: string;
  title: string;
  description: string;
  shape?: S;
  /** the real service call; it receives dryRun so the service can validate without saving */
  run(a: Actor, args: z.infer<z.ZodObject<S>>, dryRun: boolean): Promise<unknown>;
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
      return d.run(a, rest, dr !== false);
    },
  });
}

read({
  name: "assessments_list_questions",
  title: "List bank questions",
  description:
    "Question bank with filters: text q, type, tag, difficulty, status (active, draft, archived). The answer key is shown only to people who manage tests.",
  shape: {
    q: z.string().max(100).optional(),
    type: z.string().max(30).optional(),
    tag: z.string().max(40).optional(),
    difficulty: z.enum(["easy", "medium", "hard"]).optional(),
    status: z.enum(["active", "draft", "archived"]).optional(),
    limit: z.number().int().min(1).max(200).optional(),
    offset: z.number().int().min(0).optional(),
  },
  run: (a, x) => listQuestions(a, x),
});
read({
  name: "assessments_get_question",
  title: "Get a question",
  description: "One question with its versions.",
  shape: { question_id: uuid },
  run: (a, x) => getQuestion(a, x.question_id),
});
read({
  name: "assessments_export_questions",
  title: "Export questions",
  description:
    "Export the bank as JSON (all types; can be imported again) or CSV (choice, situational, short, long, typing). Audited.",
  shape: {
    format: z.enum(["json", "csv"]).default("json"),
    type: z.string().max(30).optional(),
    tag: z.string().max(40).optional(),
    difficulty: z.enum(["easy", "medium", "hard"]).optional(),
    status: z.enum(["active", "draft", "archived"]).optional(),
  },
  run: (a, x) => exportQuestions(a, x, x.format),
});
write({
  name: "assessments_create_question",
  title: "Add a question",
  description:
    "Adds a bank question (mcq_single, mcq_multiple, situational, short_answer, long_answer, case_study, typing, coding, whiteboard, figma_link, file_upload, video_answer, audio_answer, take_home). content and answer_key depend on the type; dry_run validates both.",
  shape: { question: QuestionInput },
  run: (a, x, d) => createQuestion(a, x.question, { dryRun: d }),
});
write({
  name: "assessments_update_question",
  title: "Change a question",
  description:
    "Changes a question. New content or key makes a new version; tests already taken keep the version the candidate saw.",
  shape: { question_id: uuid, changes: QuestionPatch },
  run: (a, x, d) => updateQuestion(a, x.question_id, x.changes, { dryRun: d }),
});
write({
  name: "assessments_import_questions",
  title: "Import questions",
  description:
    "Imports questions from CSV text (`csv`) or exported JSON (`questions`). Up to 500; bad rows are reported, good rows saved.",
  shape: {
    csv: z.string().max(2_000_000).optional(),
    questions: JsonImport.shape.questions.optional(),
  },
  run: (a, x, d) => {
    if (!!x.csv === !!x.questions) throw new Error("Send either csv or questions");
    return x.csv
      ? importQuestionsCsv(a, x.csv, { dryRun: d })
      : importQuestionsJson(a, { questions: x.questions! }, { dryRun: d });
  },
});
write({
  name: "assessments_draft_questions",
  title: "Draft questions with AI",
  description:
    "AI drafts questions from the job's approved rubric (task question_draft). They are saved as drafts; a person approves each one in the Magnet web app (approving is not available here).",
  shape: {
    job_id: uuid,
    count: z.number().int().min(1).max(10).default(5),
    types: z.array(z.string()).max(5).default(["mcq_single"]),
    difficulty: z.enum(["easy", "medium", "hard"]).default("medium"),
  },
  run: (a, x, d) =>
    draftQuestionsFromJob(
      a,
      x.job_id,
      { count: x.count, types: x.types, difficulty: x.difficulty },
      { dryRun: d },
    ),
});

read({
  name: "assessments_list",
  title: "List tests",
  description: "Tests with invited and completed counts. Filter by job_id and status.",
  shape: { job_id: uuid.optional(), status: z.enum(["draft", "published", "archived"]).optional() },
  run: async (a, x) => ({ assessments: await listAssessments(a, x) }),
});
read({
  name: "assessments_get",
  title: "Get a test",
  description: "One test with question count, maximum points and what stops it being published.",
  shape: { assessment_id: uuid },
  run: (a, x) => getAssessment(a, x.assessment_id),
});
read({
  name: "assessments_preview",
  title: "Preview a test",
  description: "What a candidate would see (one random draw). Nothing is saved.",
  shape: { assessment_id: uuid },
  run: (a, x) => previewAssessment(a, x.assessment_id),
});
write({
  name: "assessments_create",
  title: "Create a test",
  description:
    "Creates a test from sections of fixed questions and random draws, with timers, pass mark, negative marking and optional integrity signals.",
  shape: { assessment: AssessmentInput },
  run: (a, x, d) => createAssessment(a, x.assessment, { dryRun: d }),
});
write({
  name: "assessments_update",
  title: "Change a test",
  description: "Changes a test. Attempts already started keep their questions.",
  shape: { assessment_id: uuid, changes: AssessmentPatch },
  run: (a, x, d) => updateAssessment(a, x.assessment_id, x.changes, { dryRun: d }),
});
write({
  name: "assessments_set_status",
  title: "Publish, draft or archive a test",
  description: "Publishing checks that every random draw can be filled from the bank.",
  shape: { assessment_id: uuid, status: z.enum(["published", "draft", "archived"]) },
  run: (a, x, d) => setAssessmentStatus(a, x.assessment_id, x.status, { dryRun: d }),
});
write({
  name: "assessments_set_stage_rule",
  title: "Attach a test to a stage",
  description:
    "Invite on entering a stage and/or require the test before moving on. stage_id null removes the rule. Nobody is rejected by it. (The move-forward-by-score owner switch is web app only.)",
  shape: { assessment_id: uuid, rule: StageRuleInput },
  run: (a, x, d) => setStageRule(a, x.assessment_id, x.rule, { dryRun: d }),
});
write({
  name: "assessments_invite",
  title: "Invite candidates to a test",
  description:
    "Creates single use expiring links and sends them by email or WhatsApp (or just returns links with channel link). extra_time_pct is the accessibility setting.",
  shape: { assessment_id: uuid, invite: InviteInput },
  run: (a, x, d) => createInvites(a, x.assessment_id, x.invite, { dryRun: d }),
});
read({
  name: "assessments_list_invites",
  title: "List invites",
  description:
    "Invites of a test with status, expiry, reminders and score. Aliases while blind mode is on.",
  shape: { assessment_id: uuid },
  run: async (a, x) => ({ invites: await listInvites(a, x.assessment_id) }),
});
write({
  name: "assessments_revoke_invite",
  title: "Cancel an invite",
  description: "The link stops working.",
  shape: { invite_id: uuid },
  run: async (a, x, d) =>
    d ? { dry_run: true, would: "revoke the invite" } : revokeInvite(a, x.invite_id),
});
write({
  name: "assessments_resend_invite",
  title: "Send an invite again",
  description: "Sends the same link again.",
  shape: { invite_id: uuid },
  run: (a, x, d) => resendInvite(a, x.invite_id, { dryRun: d }),
});

read({
  name: "assessments_results",
  title: "Results of a test",
  description:
    "Every invited person with status, score, pass, answers waiting for a person and integrity SIGNALS (never a verdict). Aliases while blind mode is on.",
  shape: { assessment_id: uuid },
  run: (a, x) => resultsBoard(a, x.assessment_id),
});
read({
  name: "assessments_review_attempt",
  title: "Review an attempt",
  description:
    "One attempt: answers with the key, AI grading suggestions with evidence, code runs, timing, integrity signals.",
  shape: { attempt_id: uuid },
  run: (a, x) => attemptReview(a, x.attempt_id),
});
read({
  name: "assessments_compare",
  title: "Compare attempts",
  description: "2 to 4 attempts of the same test side by side.",
  shape: { attempt_ids: z.array(uuid).min(2).max(4) },
  run: (a, x) => compareAttempts(a, x.attempt_ids),
});
read({
  name: "assessments_application_results",
  title: "Test results of an application",
  description: "Test results for one application (what Candidate 360 shows).",
  shape: { application_id: uuid },
  run: async (a, x) => ({ assessments: await applicationAssessments(a, x.application_id) }),
});
write({
  name: "assessments_grade_answer",
  title: "Set the score of an answer",
  description:
    "A person's score for one answer (confirming or changing the AI suggestion). Audited. AI never sets a final score alone.",
  shape: { answer_id: uuid, score: z.number(), note: z.string().max(1000).optional() },
  run: (a, x, d) => overrideGrade(a, x.answer_id, { score: x.score, note: x.note }, { dryRun: d }),
});
write({
  name: "assessments_regrade",
  title: "Grade an attempt again",
  description: "Runs automatic and AI grading again. A person's scores are kept.",
  shape: { attempt_id: uuid },
  run: (a, x, d) => regrade(a, x.attempt_id, { dryRun: d }),
});

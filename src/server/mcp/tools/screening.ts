/* eslint-disable @typescript-eslint/no-explicit-any */
/** Phase 2 part A MCP tools: rubric, scoring runs, shortlist, explain, compare, blind mode, suggestions, fairness. Docs: docs/mcp-tools/screening.md. */
import { z } from "zod";
import { actorFromAuth } from "../../ats/actor";
import type { Actor } from "../../ats/ctx";
import { approveRubric } from "../../screening/approve";
import { anonymisedResume, setAutoScore, setBlindMode, unblind } from "../../screening/blind";
import { fairnessOnDemand } from "../../screening/fairness";
import { getSuggestions, respondToSuggestion } from "../../screening/learning";
import {
  cancelRun,
  estimateRun,
  estimateView,
  getRun,
  listRuns,
  startRun,
} from "../../screening/runs";
import {
  CriterionInput,
  KnockoutInput,
  RedFlagInput,
  draftRubricFromText,
  getRubricState,
  saveRubric,
} from "../../screening/rubric";
import { compareCandidates, explainRanking, getShortlist } from "../../screening/shortlist";
import { registerMcpTool, SCOPE_READ, SCOPE_WRITE, type ToolContext } from "../registry";

const dry_run = z
  .boolean()
  .default(true)
  .describe("true (default) only shows what would happen; set false to do it");
const uuid = z.string().uuid();
const GROUP = "screening";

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
  name: "screening_get_rubric",
  title: "Get the rubric",
  description:
    "The active rubric of a job (criteria with weights, knock-outs, red flags, evidence rules), the newest draft and the version history.",
  shape: { job_id: uuid },
  run: (a, x) => getRubricState(a, x.job_id),
});
write({
  name: "screening_set_criteria",
  title: "Save rubric criteria",
  description:
    "Saves a new rubric version as a DRAFT: criteria with weights 0 to 10, knock-outs (location, notice_period, work_authorisation, min_experience, skill), red flags, evidence rules. It is not used for scoring until approved. Criteria about age, gender, religion, caste, marital status, nationality, disability or appearance are refused.",
  shape: {
    job_id: uuid,
    criteria: z.array(CriterionInput).min(1).max(20),
    knockouts: z.array(KnockoutInput).max(12).optional(),
    red_flags: z.array(RedFlagInput).max(12).optional(),
    evidence_rules: z.string().max(1000).optional(),
    change_note: z.string().max(300).optional(),
  },
  would: (a, x) =>
    saveRubric(
      a,
      x.job_id,
      {
        criteria: x.criteria,
        knockouts: x.knockouts,
        redFlags: x.red_flags,
        evidenceRules: x.evidence_rules,
        changeNote: x.change_note,
      },
      { dryRun: true },
    ),
  run: (a, x) =>
    saveRubric(a, x.job_id, {
      criteria: x.criteria,
      knockouts: x.knockouts,
      redFlags: x.red_flags,
      evidenceRules: x.evidence_rules,
      changeNote: x.change_note,
    }),
});
write({
  name: "screening_draft_rubric",
  title: "Draft a rubric from plain words",
  description:
    "AI turns the recruiter's words into a draft rubric (task rubric_draft). The draft needs a person to approve it in the Magnet web app.",
  shape: { job_id: uuid, text: z.string().min(5).max(6000) },
  would: (a, x) => draftRubricFromText(a, x.job_id, x.text, { dryRun: true }),
  run: (a, x) => draftRubricFromText(a, x.job_id, x.text),
});
write({
  name: "screening_approve_rubric",
  title: "Approve a rubric version",
  description:
    "Always refused here: a person approves every rubric version in the web app. Use dry_run to preview the diff and fairness check. The result includes the fairness check (report only by default).",
  shape: { job_id: uuid, version: z.number().int().min(1) },
  would: (a, x) => approveRubric(a, x.job_id, x.version, { dryRun: true }),
  run: (a, x) => approveRubric(a, x.job_id, x.version, { viaSession: false }),
});
registerMcpTool({
  name: "screening_run",
  group: GROUP,
  title: "Score applications",
  description:
    "Scores a job's applications against the approved rubric. dry_run (default true) returns the COST ESTIMATE only: applications, tokens, dollars and the remaining monthly AI budget. Set dry_run=false with confirm_estimate_usd (the estimate you were shown) to start. scope: new (never scored), stale (rubric changed), all, selected (application_ids). Refused when the estimate exceeds the monthly budget. Scores never move a candidate.",
  scope: SCOPE_WRITE,
  input: z.object({
    job_id: uuid,
    scope: z.enum(["new", "stale", "all", "selected"]).default("new"),
    application_ids: z.array(uuid).max(5000).optional(),
    dry_run,
    confirm_estimate_usd: z.number().min(0).optional(),
    allow_partial: z.boolean().default(false),
  }) as any,
  async run(args: any, ctx: ToolContext) {
    const a = actorFromAuth(ctx.db, ctx.auth, "mcp");
    if (args.dry_run !== false)
      return {
        dry_run: true,
        estimate: estimateView(
          await estimateRun(a, args.job_id, {
            scope: args.scope,
            applicationIds: args.application_ids,
          }),
        ),
      };
    return startRun(
      a,
      args.job_id,
      {
        scope: args.scope,
        applicationIds: args.application_ids,
        confirm: true,
        confirmEstimateUsd: args.confirm_estimate_usd,
        allowPartial: args.allow_partial,
      },
      "api",
    );
  },
});
read({
  name: "screening_run_status",
  title: "Scoring run status",
  description:
    "Live counts of a scoring run (done, cached, failed, cost, status running/done/cancelled/budget_stopped). Omit run_id to list the job's recent runs.",
  shape: { run_id: uuid.optional(), job_id: uuid.optional() },
  run: (a, x) =>
    x.run_id
      ? getRun(a, x.run_id)
      : x.job_id
        ? listRuns(a, x.job_id)
        : Promise.reject(new Error("Pass run_id or job_id")),
});
write({
  name: "screening_cancel_run",
  title: "Stop a scoring run",
  description: "Stops a running scoring run. Scores already made are kept.",
  shape: { run_id: uuid },
  run: (a, x) => cancelRun(a, x.run_id),
});
read({
  name: "screening_get_shortlist",
  title: "Get the shortlist",
  description:
    "Scored applications of a job ranked by Match (0 to 100) with per-criterion scores, confidence, knock-out results, reasons for the top N and why-not for borderline ones. Names are aliases while blind mode is on.",
  shape: { job_id: uuid, top_n: z.number().int().min(1).max(200).optional() },
  run: (a, x) => getShortlist(a, x.job_id, { topN: x.top_n }),
});
read({
  name: "screening_explain",
  title: "Explain a ranking",
  description:
    "Explains one candidate's rank from the stored evidence: points per criterion, the biggest gap, neighbours and what is still unknown. No AI call.",
  shape: { application_id: uuid },
  run: (a, x) => explainRanking(a, x.application_id),
});
read({
  name: "screening_compare",
  title: "Compare candidates",
  description:
    "Side by side comparison of 2 to 4 scored candidates of one job, criterion by criterion with evidence.",
  shape: { job_id: uuid, application_ids: z.array(uuid).min(2).max(4) },
  run: (a, x) => compareCandidates(a, x.job_id, x.application_ids),
});
write({
  name: "screening_set_blind_mode",
  title: "Switch blind mode",
  description:
    "Turns blind mode on or off for a job. While on, names, photos, gender cues, college, address and contact details are hidden in lists, pipeline, Candidate 360 and shortlists.",
  shape: { job_id: uuid, on: z.boolean() },
  run: (a, x) => setBlindMode(a, x.job_id, x.on),
});
write({
  name: "screening_set_auto_score",
  title: "Switch scoring of new applicants",
  description:
    "Turns 'score all new applicants' on or off for a job (off by default). Scoring respects the monthly AI budget.",
  shape: { job_id: uuid, on: z.boolean() },
  run: (a, x) => setAutoScore(a, x.job_id, x.on),
});
write({
  name: "screening_unblind",
  title: "Un-blind an application",
  description:
    "Shows the identity of a blinded application to the person behind this key. A reason is required and an audit entry is written.",
  shape: { application_id: uuid, reason: z.string().min(3).max(300) },
  would: (a, x) => unblind(a, x.application_id, x.reason, { dryRun: true }),
  run: (a, x) => unblind(a, x.application_id, x.reason),
});
read({
  name: "screening_anonymised_resume",
  title: "Anonymised resume",
  description:
    "The resume text with name, contact, address, gender cues, age, marital status, religion and college removed (what the scorer sees).",
  shape: { application_id: uuid },
  run: (a, x) => anonymisedResume(a, x.application_id),
});
read({
  name: "screening_weight_suggestions",
  title: "Weight suggestions",
  description:
    "Suggested rubric weight changes learned from the advance and reject decisions people made. Suggestions only.",
  shape: { job_id: uuid },
  run: async (a, x) => ({ suggestions: await getSuggestions(a, x.job_id) }),
});
write({
  name: "screening_respond_suggestion",
  title: "Accept or dismiss a suggestion",
  description:
    "Dismiss a suggestion. Accepting is refused here because it makes a new rubric version: a person accepts it in the web app.",
  shape: { suggestion_id: uuid, accept: z.boolean() },
  run: (a, x) => respondToSuggestion(a, x.suggestion_id, x.accept, { viaSession: false }),
});
read({
  name: "screening_fairness",
  title: "Fairness report",
  description:
    "Pass rates and adverse impact ratios by college tier and consented declared fields for the last N days (one job or the workspace). Report only.",
  shape: { job_id: uuid.optional(), days: z.number().int().min(1).max(365).optional() },
  run: (a, x) => fairnessOnDemand(a, x.job_id ?? null, x.days ?? 30),
});

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Phase 2 part A resources: rubric, scoring runs, shortlist, explain, compare, blind mode, learning suggestions, fairness.
 * Thin: validation here, rules in src/server/screening. Docs: docs/SCREENING.md, docs/mcp-tools/screening.md.
 * Roles: Interviewer and Agency get 403 on every route here (they never see AI scores). Approving an AI drafted rubric needs the web session.
 */
import { z } from "zod";
import { actorFromAuth } from "../ats/actor";
import type { Actor } from "../ats/ctx";
import { approveRubric } from "../screening/approve";
import { anonymisedResume, setAutoScore, setBlindMode, unblind } from "../screening/blind";
import { fairnessOnDemand, listReports } from "../screening/fairness";
import { getSuggestions, respondToSuggestion } from "../screening/learning";
import {
  estimateView,
  RunInput,
  cancelRun,
  estimateRun,
  getRun,
  listRuns,
  startRun,
} from "../screening/runs";
import { draftRubricFromText, getRubricState, RubricInput, saveRubric } from "../screening/rubric";
import { compareCandidates, explainRanking, getShortlist } from "../screening/shortlist";
import { defineRoute, type RouteContext } from "./router";

const Obj = z.record(z.string(), z.unknown());
const isSession = (ctx: RouteContext<any, any>) => ctx.auth.keyId.startsWith("session");
const actor = (ctx: RouteContext<any, any>): Actor =>
  actorFromAuth(
    ctx.db,
    ctx.auth,
    isSession(ctx) ? "web" : "api",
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
    tag: "Screening",
    response: d.response ?? Obj,
    async handler(ctx) {
      const out = await d.handler(actor(ctx), ctx);
      if (out && typeof out === "object" && "__created" in out)
        return { status: 201, data: out.data };
      return { data: out };
    },
  } as Def);
const created = (data: unknown) => ({ __created: true, data });

r({
  method: "GET",
  path: "/jobs/{id}/rubric",
  operationId: "getRubric",
  summary:
    "The active rubric of a job, the newest draft, version history and the default from the job's skills",
  scope: "read",
  handler: (a, c) => getRubricState(a, c.params.id),
});
r({
  method: "PUT",
  path: "/jobs/{id}/rubric",
  operationId: "saveRubric",
  summary:
    "Save a new rubric version as a draft (criteria with weights, knock-outs, red flags, evidence rules). It is not used until approved. dry_run validates only",
  scope: "write",
  body: RubricInput.and(z.object({ dry_run: z.boolean().default(false) })),
  handler: async (a, c) =>
    created(await saveRubric(a, c.params.id, c.body, { dryRun: c.body.dry_run })),
});
r({
  method: "POST",
  path: "/jobs/{id}/rubric/draft",
  operationId: "draftRubric",
  summary:
    "Turn plain words into a draft rubric with the rubric_draft AI task. The draft is saved as a version and needs a person to approve it in the web app",
  scope: "write",
  body: z.object({ text: z.string().min(5).max(6000), dry_run: z.boolean().default(false) }),
  handler: async (a, c) =>
    created(await draftRubricFromText(a, c.params.id, c.body.text, { dryRun: c.body.dry_run })),
});
r({
  method: "POST",
  path: "/jobs/{id}/rubric/{version}/approve",
  operationId: "approveRubric",
  summary:
    "Approve a rubric version so scoring uses it. A version drafted by AI can only be approved from the web app. Attaches the fairness check (report only by default)",
  scope: "write",
  body: z.object({ dry_run: z.boolean().default(false) }).default({ dry_run: false }),
  handler: (a, c) =>
    approveRubric(a, c.params.id, Number(c.params.version), {
      viaSession: isSession(c),
      dryRun: c.body.dry_run,
    }),
});

r({
  method: "POST",
  path: "/jobs/{id}/scoring/estimate",
  operationId: "estimateScoring",
  summary:
    "Cost estimate before scoring: how many applications, tokens, dollars, and what is left of the monthly AI budget",
  scope: "read",
  body: RunInput.default({ scope: "new" }),
  handler: async (a, c) => estimateView(await estimateRun(a, c.params.id, c.body)),
});
r({
  method: "POST",
  path: "/jobs/{id}/scoring/runs",
  operationId: "startScoring",
  summary:
    "Start a bulk scoring run. Needs confirm: true (and ideally confirm_estimate_usd from the estimate). Refused when the estimate exceeds the monthly budget unless allow_partial is true",
  scope: "write",
  body: RunInput.and(
    z.object({
      confirm: z.boolean().default(false),
      confirm_estimate_usd: z.number().optional(),
      allow_partial: z.boolean().default(false),
    }),
  ),
  handler: async (a, c) =>
    created(
      await startRun(
        a,
        c.params.id,
        {
          ...c.body,
          confirmEstimateUsd: c.body.confirm_estimate_usd,
          allowPartial: c.body.allow_partial,
        },
        isSession(c) ? "manual" : "api",
      ),
    ),
});
r({
  method: "GET",
  path: "/jobs/{id}/scoring/runs",
  operationId: "listScoringRuns",
  summary: "Recent scoring runs of a job",
  scope: "read",
  handler: (a, c) => listRuns(a, c.params.id),
});
r({
  method: "GET",
  path: "/scoring/runs/{id}",
  operationId: "getScoringRun",
  summary:
    "One scoring run with live counts (done, cached, failed, cost). Stream: GET /api/screening/runs/{id}/events",
  scope: "read",
  handler: (a, c) => getRun(a, c.params.id),
});
r({
  method: "POST",
  path: "/scoring/runs/{id}/cancel",
  operationId: "cancelScoringRun",
  summary: "Stop a running scoring run; scores already made are kept",
  scope: "write",
  handler: (a, c) => cancelRun(a, c.params.id),
});

r({
  method: "GET",
  path: "/jobs/{id}/shortlist",
  operationId: "getShortlist",
  summary:
    "Every scored application of the job ranked by Match with per-criterion scores, knock-out results, reasons for the top N and why-not for borderline ones",
  scope: "read",
  query: z.object({ top_n: z.coerce.number().int().min(1).max(200).default(10) }),
  handler: (a, c) => getShortlist(a, c.params.id, { topN: c.query.top_n }),
});
r({
  method: "GET",
  path: "/applications/{id}/explain",
  operationId: "explainRanking",
  summary: "Explain this candidate's ranking from the stored evidence (no AI call)",
  scope: "read",
  handler: (a, c) => explainRanking(a, c.params.id),
});
r({
  method: "POST",
  path: "/jobs/{id}/compare",
  operationId: "compareCandidates",
  summary: "Side by side comparison of 2 to 4 scored candidates of a job",
  scope: "read",
  body: z.object({ application_ids: z.array(z.string().uuid()).min(2).max(4) }),
  handler: (a, c) => compareCandidates(a, c.params.id, c.body.application_ids),
});

r({
  method: "PUT",
  path: "/jobs/{id}/screening-settings",
  operationId: "setScreeningSettings",
  summary:
    "Per job switches: blind_mode (hide identity until un-blinded) and auto_score_new (score new applicants on arrival, off by default)",
  scope: "write",
  body: z.object({ blind_mode: z.boolean().optional(), auto_score_new: z.boolean().optional() }),
  handler: async (a, c) => {
    const out: Record<string, unknown> = {};
    if (c.body.blind_mode != null)
      Object.assign(out, await setBlindMode(a, c.params.id, c.body.blind_mode));
    if (c.body.auto_score_new != null)
      Object.assign(out, await setAutoScore(a, c.params.id, c.body.auto_score_new));
    return out;
  },
});
r({
  method: "POST",
  path: "/applications/{id}/unblind",
  operationId: "unblindApplication",
  summary:
    "Show the identity of a blinded application to yourself. Needs a reason; writes an audit entry",
  scope: "write",
  body: z.object({ reason: z.string().min(3).max(300), dry_run: z.boolean().default(false) }),
  handler: (a, c) => unblind(a, c.params.id, c.body.reason, { dryRun: c.body.dry_run }),
});
r({
  method: "GET",
  path: "/applications/{id}/anonymised-resume",
  operationId: "anonymisedResume",
  summary:
    "The resume text with name, contact, address, gender cues, age, marital status, religion and college removed",
  scope: "read",
  handler: (a, c) => anonymisedResume(a, c.params.id),
});

r({
  method: "GET",
  path: "/jobs/{id}/weight-suggestions",
  operationId: "weightSuggestions",
  summary:
    "Suggested rubric weight changes learned from the decisions people made. Suggestions only",
  scope: "read",
  handler: async (a, c) => ({ suggestions: await getSuggestions(a, c.params.id) }),
});
r({
  method: "POST",
  path: "/weight-suggestions/{id}",
  operationId: "respondWeightSuggestion",
  summary:
    "Accept (saves and approves a new rubric version with that weight) or dismiss a suggestion",
  scope: "write",
  body: z.object({ accept: z.boolean() }),
  handler: (a, c) =>
    respondToSuggestion(a, c.params.id, c.body.accept, { viaSession: isSession(c) }),
});

r({
  method: "GET",
  path: "/screening/fairness",
  operationId: "fairnessReport",
  summary:
    "Pass rates and adverse impact ratios by college tier and consented declared fields (live, last N days); job_id narrows it to one job",
  scope: "read",
  query: z.object({
    job_id: z.string().uuid().optional(),
    days: z.coerce.number().int().min(1).max(365).default(30),
  }),
  handler: (a, c) => fairnessOnDemand(a, c.query.job_id ?? null, c.query.days),
});
r({
  method: "GET",
  path: "/screening/fairness/reports",
  operationId: "fairnessReports",
  summary: "Stored monthly fairness reports",
  scope: "read",
  handler: async (a) => ({ reports: await listReports(a) }),
});

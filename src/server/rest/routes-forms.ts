/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Phase 5 part A resources: Magnet Forms (forms, drafts, publishing, responses, analytics, sharing, AI helpers).
 * Thin: validation here, rules in src/server/forms. Docs: docs/FORMS.md, docs/mcp-tools/forms.md.
 * Confirming an AI drafted form and approving drop-off recovery text need the web session (a person must do both).
 */
import { z } from "zod";
import { actorFromAuth } from "../ats/actor";
import { E, type Actor } from "../ats/ctx";
import { clientIp } from "../api/http";
import { aiDraftForm, aiKnockouts, aiSummary } from "../forms/ai";
import {
  deleteResponse,
  exportResponses,
  formAnalytics,
  getResponse,
  listResponses,
  responseFileUrl,
  shareInfo,
} from "../forms/responses";
import {
  CreateFormInput,
  UpdateFormInput,
  archiveForm,
  closeForm,
  createForm,
  duplicateForm,
  getForm,
  getVersion,
  listForms,
  listTemplates,
  listVersions,
  publishForm,
  reopenForm,
  restoreVersion,
  reviewAiDraft,
  saveDraft,
  setAbTest,
  setRecovery,
  updateForm,
  validateForm,
} from "../forms/service";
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
    tag: "Forms",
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
const webOnly = (ctx: RouteContext<any, any>, what: string) => {
  if (!isSession(ctx))
    throw E.forbidden(
      `${what} needs a person in the Magnet web app. It cannot be done with an API key.`,
    );
};

r({
  method: "GET",
  path: "/forms",
  operationId: "listForms",
  summary:
    "Forms with response counts. Filter by status (draft, published, closed, archived), name text and job",
  scope: "read",
  query: z.object({
    status: z.enum(["draft", "published", "closed", "archived"]).optional(),
    q: z.string().max(100).optional(),
    job_id: z.string().uuid().optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  }),
  handler: (a, c) => listForms(a, c.query),
});
r({
  method: "GET",
  path: "/forms/templates",
  operationId: "listFormTemplates",
  summary:
    "Built in templates: job application, intern application, campus drive, walk-in, referral, mentor, candidate feedback, offer acceptance details, pre-joining details",
  scope: "read",
  handler: (a) => Promise.resolve(listTemplates(a)),
});
r({
  method: "POST",
  path: "/forms",
  operationId: "createForm",
  summary:
    "Create a form from a template (or a full definition). It starts as a draft; publishing is a separate step. dry_run checks only",
  scope: "write",
  body: CreateFormInput.extend({ dry_run: z.boolean().default(false) }),
  handler: async (a, c) => {
    const { dry_run, ...rest } = c.body;
    return created(await createForm(a, rest, { dryRun: dry_run }));
  },
});
r({
  method: "GET",
  path: "/forms/{id}",
  operationId: "getForm",
  summary: "One form with its drafts, live versions, links, settings and what stops publishing",
  scope: "read",
  handler: (a, c) => getForm(a, c.params.id),
});
r({
  method: "PATCH",
  path: "/forms/{id}",
  operationId: "updateForm",
  summary:
    "Rename, change the address (not while live) or the settings: job, pool, drive, campaign, wiring, duplicate rule, response limit, open and close dates, captcha",
  scope: "write",
  body: UpdateFormInput.extend({ dry_run: z.boolean().default(false) }),
  handler: (a, c) => {
    const { dry_run, ...rest } = c.body;
    return updateForm(a, c.params.id, rest, { dryRun: dry_run });
  },
});
r({
  method: "PUT",
  path: "/forms/{id}/draft",
  operationId: "saveFormDraft",
  summary:
    "Save the working copy (variant A or B). The definition is checked against the schema, custom CSS is rewritten to the safe subset, and the problems found are returned",
  scope: "write",
  body: z.object({
    definition: Obj,
    variant: z.enum(["A", "B"]).default("A"),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) =>
    saveDraft(a, c.params.id, c.body.definition, {
      variant: c.body.variant,
      dryRun: c.body.dry_run,
    }),
});
r({
  method: "GET",
  path: "/forms/{id}/validate",
  operationId: "validateForm",
  summary:
    "Everything that is wrong or risky in the draft: missing consent question, bad jumps, unknown recall, LinkedIn import switched off",
  scope: "read",
  query: z.object({ variant: z.enum(["A", "B"]).default("A") }),
  handler: (a, c) => validateForm(a, c.params.id, c.query.variant),
});
r({
  method: "POST",
  path: "/forms/{id}/publish",
  operationId: "publishForm",
  summary:
    "Make the draft live as a new version. Refused while there are errors, and for an AI drafted form until a person reviewed it in the web app. dry_run lists what would stop it",
  scope: "write",
  body: z
    .object({ note: z.string().max(200).optional(), dry_run: z.boolean().default(false) })
    .default({ dry_run: false }),
  handler: (a, c) => publishForm(a, c.params.id, { note: c.body.note, dryRun: c.body.dry_run }),
});
r({
  method: "POST",
  path: "/forms/{id}/close",
  operationId: "closeForm",
  summary: "Stop taking answers; the link shows the closed message",
  scope: "write",
  body: dry.default({ dry_run: false }),
  handler: (a, c) => closeForm(a, c.params.id, { dryRun: c.body.dry_run }),
});
r({
  method: "POST",
  path: "/forms/{id}/reopen",
  operationId: "reopenForm",
  summary: "Take answers again",
  scope: "write",
  body: dry.default({ dry_run: false }),
  handler: (a, c) => reopenForm(a, c.params.id, { dryRun: c.body.dry_run }),
});
r({
  method: "POST",
  path: "/forms/{id}/archive",
  operationId: "archiveForm",
  summary: "Archive a form; the link stops working and responses are kept",
  scope: "write",
  body: dry.default({ dry_run: false }),
  handler: (a, c) => archiveForm(a, c.params.id, { dryRun: c.body.dry_run }),
});
r({
  method: "POST",
  path: "/forms/{id}/restore",
  operationId: "restoreForm",
  summary: "Bring an archived form back as closed",
  scope: "write",
  body: dry.default({ dry_run: false }),
  handler: (a, c) => archiveForm(a, c.params.id, { dryRun: c.body.dry_run, restore: true }),
});
r({
  method: "POST",
  path: "/forms/{id}/duplicate",
  operationId: "duplicateForm",
  summary: "Copy a form (questions and settings, not responses) under a new address",
  scope: "write",
  body: z
    .object({ name: z.string().max(120).optional(), dry_run: z.boolean().default(false) })
    .default({ dry_run: false }),
  handler: async (a, c) =>
    created(await duplicateForm(a, c.params.id, c.body.name, { dryRun: c.body.dry_run })),
});
r({
  method: "GET",
  path: "/forms/{id}/versions",
  operationId: "listFormVersions",
  summary: "Every saved and published version",
  scope: "read",
  handler: (a, c) => listVersions(a, c.params.id),
});
r({
  method: "GET",
  path: "/forms/{id}/versions/{version_id}",
  operationId: "getFormVersion",
  summary: "One version with its definition",
  scope: "read",
  handler: (a, c) => getVersion(a, c.params.id, c.params.version_id),
});
r({
  method: "POST",
  path: "/forms/{id}/versions/{version_id}/restore",
  operationId: "restoreFormVersion",
  summary: "Copy an older version into the draft",
  scope: "write",
  body: dry.default({ dry_run: false }),
  handler: (a, c) =>
    restoreVersion(a, c.params.id, c.params.version_id, { dryRun: c.body.dry_run }),
});
r({
  method: "PUT",
  path: "/forms/{id}/ab",
  operationId: "setFormAbTest",
  summary:
    "Start or stop an A/B test of two versions of the form. The copy for B starts as a copy of A's draft",
  scope: "write",
  body: z.object({
    enabled: z.boolean(),
    weight_b: z.number().int().min(0).max(100).optional(),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) =>
    setAbTest(
      a,
      c.params.id,
      { enabled: c.body.enabled, weight_b: c.body.weight_b },
      { dryRun: c.body.dry_run },
    ),
});
r({
  method: "POST",
  path: "/forms/{id}/review",
  operationId: "reviewFormDraft",
  summary: "A person confirms they read an AI drafted form. Web app only",
  scope: "write",
  handler: (a, c) => {
    webOnly(c, "Confirming an AI drafted form");
    return reviewAiDraft(a, c.params.id);
  },
});
r({
  method: "PUT",
  path: "/forms/{id}/recovery",
  operationId: "setFormRecovery",
  summary:
    "Drop-off recovery: delay and message text. Approving the text, which switches the feature on, needs a person in the web app. Changing the text removes the approval",
  scope: "write",
  body: z.object({
    enabled: z.boolean(),
    after_hours: z.number().int().min(1).max(168).optional(),
    subject: z.string().max(150).optional(),
    body: z.string().max(1500).optional(),
    approve: z.boolean().optional(),
  }),
  handler: (a, c) => {
    if (c.body.approve || c.body.enabled) webOnly(c, "Approving the recovery message");
    return setRecovery(a, c.params.id, c.body);
  },
});
r({
  method: "GET",
  path: "/forms/{id}/responses",
  operationId: "listFormResponses",
  summary: "Responses (partial, completed, spam) with a short preview. Needs access to answers",
  scope: "read",
  query: z.object({
    status: z.enum(["partial", "completed", "spam", "review"]).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  }),
  handler: (a, c) => listResponses(a, c.params.id, c.query),
});
r({
  method: "GET",
  path: "/forms/{id}/responses/export",
  operationId: "exportFormResponses",
  summary: "Completed responses as CSV text. Audited",
  scope: "read",
  handler: (a, c) => exportResponses(a, c.params.id),
});
r({
  method: "GET",
  path: "/forms/{id}/responses/{response_id}",
  operationId: "getFormResponse",
  summary: "One response with every answer and file. Audited",
  scope: "read",
  handler: (a, c) => getResponse(a, c.params.id, c.params.response_id),
});
r({
  method: "GET",
  path: "/forms/{id}/files/{file_id}",
  operationId: "getFormFileUrl",
  summary: "A five minute download link for one uploaded file. Audited",
  scope: "read",
  handler: (a, c) => responseFileUrl(a, c.params.id, c.params.file_id),
});
r({
  method: "POST",
  path: "/forms/{id}/responses/{response_id}/delete",
  operationId: "deleteFormResponse",
  summary: "Delete a response and its files (not allowed when it created a candidate)",
  scope: "write",
  body: dry.default({ dry_run: false }),
  handler: (a, c) =>
    deleteResponse(a, c.params.id, c.params.response_id, { dryRun: c.body.dry_run }),
});
r({
  method: "GET",
  path: "/forms/{id}/analytics",
  operationId: "formAnalytics",
  summary:
    "Views, starts, completion, drop-off per question, devices, sources, A/B comparison and a daily timeline",
  scope: "read",
  query: z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }),
  handler: (a, c) => formAnalytics(a, c.params.id, { days: c.query.days }),
});
r({
  method: "GET",
  path: "/forms/{id}/share",
  operationId: "formShare",
  summary:
    "Link, QR code, embed snippets (standard, popup, slider, side tab, popover), WhatsApp and SMS text, pre-filled link",
  scope: "read",
  query: z.object({
    source: z.string().max(40).optional(),
    campaign: z.string().max(60).optional(),
  }),
  handler: (a, c) => shareInfo(a, c.params.id, c.query),
});
r({
  method: "POST",
  path: "/forms/ai/draft",
  operationId: "aiDraftForm",
  summary:
    "Describe the form you want; AI drafts it as a DRAFT form that a person must review in the web app before it can be published",
  scope: "write",
  body: z.object({
    description: z.string().min(3).max(3000),
    job_id: z.string().uuid().optional(),
    name: z.string().max(120).optional(),
    dry_run: z.boolean().default(false),
  }),
  handler: async (a, c) => created(await aiDraftForm(a, c.body, { dryRun: c.body.dry_run })),
});
r({
  method: "POST",
  path: "/forms/ai/knockouts",
  operationId: "aiFormKnockouts",
  summary:
    "AI suggests knock-out questions for a job. Suggestions only; a knock-out flags an application for a person and never rejects",
  scope: "write",
  body: z.object({
    job_id: z.string().uuid(),
    form_id: z.string().uuid().optional(),
    count: z.number().int().min(1).max(8).default(4),
  }),
  handler: (a, c) => aiKnockouts(a, c.body),
});
r({
  method: "POST",
  path: "/forms/{id}/ai/summary",
  operationId: "aiFormSummary",
  summary:
    "AI summary of the answers to one open text question: themes, counts, sentiment. Answers are sent as data blocks only",
  scope: "write",
  body: z.object({ question_id: z.string().max(40) }),
  handler: (a, c) => aiSummary(a, c.params.id, c.body.question_id),
});

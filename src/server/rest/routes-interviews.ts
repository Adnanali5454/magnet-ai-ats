/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Phase 3 part A resources: interviews, slot suggestions, panel kit, scorecards (blind until submit), debrief, interviewer settings, walk-in drives.
 * Thin: validation here, rules in src/server/interviews. Docs: docs/INTERVIEWS.md, docs/mcp-tools/interviews.md.
 * Roles: see src/lib/roles.ts (interviews.view / interviews.manage / scorecards.submit). Agency gets 403 on every route here.
 */
import { z } from "zod";
import { actorFromAuth } from "../ats/actor";
import type { Actor } from "../ats/ctx";
import {
  AvailabilityInput,
  getAvailability,
  listInterviewers,
  saveAvailability,
} from "../interviews/availability";
import {
  DriveInput,
  callNext,
  createDrive,
  driveBoard,
  listDrives,
  registerWalkIn,
  rotateDriveToken,
  setDriveStatus,
} from "../interviews/drives";
import { DebriefNoteInput, getDebrief, getPanelKit, saveDebriefNote } from "../interviews/kit";
import { interviewerAnalytics } from "../interviews/analytics";
import {
  AmendInput,
  ScorecardInput,
  amendScorecard,
  getMyScorecard,
  listScorecards,
  saveScorecard,
} from "../interviews/scorecards";
import {
  BookInput,
  CreateInput,
  NoShowInput,
  bookInterview,
  cancelByStaff,
  completeInterview,
  createInterview,
  findSlotsFor,
  getInterview,
  listInterviews,
  markNoShow,
  resendLink,
} from "../interviews/service";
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
    tag: "Interviews",
    response: d.response ?? Obj,
    async handler(ctx) {
      const out = await d.handler(actor(ctx), ctx);
      if (out && typeof out === "object" && "__created" in out)
        return { status: 201, data: out.data };
      return { data: out };
    },
  } as Def);
const created = (data: unknown) => ({ __created: true, data });
const dry = z.object({ dry_run: z.boolean().default(false) }).default({ dry_run: false });

r({
  method: "GET",
  path: "/interviews",
  operationId: "listInterviews",
  summary: "Interviews in a date range (calendar feed) or by job, candidate, application, status",
  scope: "read",
  query: z.object({
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
    status: z.string().optional(),
    job_id: z.string().optional(),
    candidate_id: z.string().optional(),
    application_id: z.string().optional(),
    mine: z.enum(["true", "false"]).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(200),
  }),
  handler: async (a, c) => ({
    items: await listInterviews(a, { ...c.query, mine: c.query.mine === "true" }),
  }),
});
r({
  method: "POST",
  path: "/interviews",
  operationId: "createInterview",
  summary:
    "Create an interview: fixed time, a self-schedule link for the candidate, or proposed slots. dry_run checks the panel and says what would happen",
  scope: "write",
  body: CreateInput,
  handler: async (a, c) => created(await createInterview(a, c.body)),
});
r({
  method: "POST",
  path: "/interviews/slots",
  operationId: "suggestInterviewSlots",
  summary:
    "Open times when all required people (and enough of a round robin pool) are free: working hours, buffers, load limits and calendars respected",
  scope: "read",
  body: z.object({
    duration_min: z.number().int().min(10).max(480).default(45),
    participants: z.array(z.string().uuid()).max(12).default([]),
    pool: z.array(z.string().uuid()).max(30).default([]),
    pool_size: z.number().int().min(1).max(5).default(1),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
    step_min: z.number().int().min(5).max(120).optional(),
    exclude_interview_id: z.string().uuid().optional(),
    limit: z.number().int().min(1).max(500).optional(),
  }),
  handler: (a, c) => findSlotsFor(a, c.body),
});
r({
  method: "GET",
  path: "/interviews/analytics",
  operationId: "interviewerAnalytics",
  summary:
    "Interviewer quality: scorecards submitted, time to submit, leniency versus the panel, question coverage",
  scope: "read",
  query: z.object({
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
  }),
  handler: (a, c) => interviewerAnalytics(a, c.query),
});
r({
  method: "GET",
  path: "/interviews/{id}",
  operationId: "getInterview",
  summary:
    "One interview with its panel, status and (for staff) the candidate's self-schedule link",
  scope: "read",
  handler: (a, c) => getInterview(a, c.params.id),
});
r({
  method: "POST",
  path: "/interviews/{id}/book",
  operationId: "bookInterview",
  summary:
    "Book or reschedule to a time. Same rules as the candidate page; override is for Admin and Recruiter",
  scope: "write",
  body: BookInput,
  handler: (a, c) => bookInterview(a, c.params.id, c.body),
});
r({
  method: "POST",
  path: "/interviews/{id}/cancel",
  operationId: "cancelInterview",
  summary: "Cancel an interview and tell the candidate and the panel",
  scope: "write",
  body: z.object({
    reason: z.string().max(300).optional(),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) => cancelByStaff(a, c.params.id, c.body),
});
r({
  method: "POST",
  path: "/interviews/{id}/complete",
  operationId: "completeInterview",
  summary: "Mark a scheduled interview as done",
  scope: "write",
  body: dry,
  handler: (a, c) => completeInterview(a, c.params.id, c.body),
});
r({
  method: "POST",
  path: "/interviews/{id}/no-show",
  operationId: "markInterviewNoShow",
  summary:
    "Mark the candidate or an interviewer as a no show; the candidate gets a follow up with a new link",
  scope: "write",
  body: NoShowInput,
  handler: (a, c) => markNoShow(a, c.params.id, c.body),
});
r({
  method: "POST",
  path: "/interviews/{id}/resend-link",
  operationId: "resendInterviewLink",
  summary:
    "Send the candidate the self-schedule link (or the confirmation) again and extend the link",
  scope: "write",
  body: dry,
  handler: async (a, c) =>
    c.body.dry_run ? { dry_run: true, would: "send the link again" } : resendLink(a, c.params.id),
});
r({
  method: "GET",
  path: "/interviews/{id}/kit",
  operationId: "getPanelKit",
  summary:
    "Panel kit: candidate summary, resume link, rubric, suggested questions, previous round notes (names follow blind mode)",
  scope: "read",
  handler: (a, c) => getPanelKit(a, c.params.id),
});
r({
  method: "GET",
  path: "/interviews/{id}/scorecard",
  operationId: "getMyScorecard",
  summary: "Your own scorecard for this interview and its criteria (nobody else's)",
  scope: "read",
  handler: (a, c) => getMyScorecard(a, c.params.id),
});
r({
  method: "PUT",
  path: "/interviews/{id}/scorecard",
  operationId: "saveMyScorecard",
  summary:
    "Save your scorecard as a draft, or submit it (locks it). Other people's scorecards stay hidden from you until you submit",
  scope: "write",
  body: ScorecardInput,
  handler: (a, c) => saveScorecard(a, c.params.id, c.body),
});
r({
  method: "GET",
  path: "/interviews/{id}/scorecards",
  operationId: "listScorecards",
  summary:
    "All scorecards of an interview. Hidden for panel members until they have submitted their own. Every read is audited",
  scope: "read",
  handler: (a, c) => listScorecards(a, c.params.id),
});
r({
  method: "POST",
  path: "/scorecards/{id}/amend",
  operationId: "amendScorecard",
  summary: "Change a submitted scorecard with a reason; the old and new versions are kept",
  scope: "write",
  body: AmendInput,
  handler: (a, c) => amendScorecard(a, c.params.id, c.body),
});

r({
  method: "GET",
  path: "/applications/{id}/debrief",
  operationId: "getDebrief",
  summary:
    "Debrief: every submitted scorecard side by side, agreement, recommendations and the human decision notes",
  scope: "read",
  query: z.object({ stage_id: z.string().uuid().optional() }),
  handler: (a, c) => getDebrief(a, c.params.id, c.query.stage_id),
});
r({
  method: "POST",
  path: "/applications/{id}/debrief-notes",
  operationId: "saveDebriefNote",
  summary: "Write the human decision note (hire, no hire, undecided). AI never writes this",
  scope: "write",
  body: DebriefNoteInput,
  handler: async (a, c) => created(await saveDebriefNote(a, c.params.id, c.body)),
});

r({
  method: "GET",
  path: "/interviewers",
  operationId: "listInterviewers",
  summary: "People who can sit on a panel with this week's load",
  scope: "read",
  handler: async (a) => ({ items: await listInterviewers(a) }),
});
r({
  method: "GET",
  path: "/interviewers/me/availability",
  operationId: "getMyAvailability",
  summary: "Your working hours, buffers, load limits and calendar",
  scope: "read",
  handler: (a) => getAvailability(a),
});
r({
  method: "PUT",
  path: "/interviewers/me/availability",
  operationId: "saveMyAvailability",
  summary: "Save your working hours, buffers, load limits and calendar",
  scope: "write",
  body: AvailabilityInput,
  handler: (a, c) => saveAvailability(a, undefined, c.body),
});
r({
  method: "GET",
  path: "/interviewers/{id}/availability",
  operationId: "getAvailability",
  summary: "Someone's working hours and load limits (Coordinator and up)",
  scope: "read",
  handler: (a, c) => getAvailability(a, c.params.id),
});
r({
  method: "PUT",
  path: "/interviewers/{id}/availability",
  operationId: "saveAvailability",
  summary: "Set someone's working hours and load limits (Coordinator and up)",
  scope: "write",
  body: AvailabilityInput,
  handler: (a, c) => saveAvailability(a, c.params.id, c.body),
});

r({
  method: "GET",
  path: "/interview-drives",
  operationId: "listDrives",
  summary: "Walk-in drives with counts",
  scope: "read",
  query: z.object({ status: z.enum(["open", "closed"]).optional() }),
  handler: async (a, c) => ({ items: await listDrives(a, c.query) }),
});
r({
  method: "POST",
  path: "/interview-drives",
  operationId: "createDrive",
  secretResponse: true,
  summary: "Create a walk-in drive: bulk slots, token queue and a QR check-in link (shown once)",
  scope: "write",
  body: DriveInput,
  handler: async (a, c) => created(await createDrive(a, c.body)),
});
r({
  method: "GET",
  path: "/interview-drives/{id}",
  operationId: "getDriveBoard",
  summary: "Drive board: counts and the token queue (names follow blind mode)",
  scope: "read",
  handler: (a, c) => driveBoard(a, c.params.id),
});
r({
  method: "POST",
  path: "/interview-drives/{id}/walk-ins",
  operationId: "registerWalkIn",
  summary: "Register an application as a walk-in; it gets the next queue token",
  scope: "write",
  body: z.object({ application_id: z.string().uuid(), slot_id: z.string().uuid().optional() }),
  handler: async (a, c) =>
    created(await registerWalkIn(a, c.params.id, c.body.application_id, c.body.slot_id)),
});
r({
  method: "POST",
  path: "/interview-drives/{id}/call-next",
  operationId: "callNextWalkIn",
  summary: "Call the next checked-in person to the chosen interviewers",
  scope: "write",
  body: z.object({ user_ids: z.array(z.string().uuid()).min(1).max(6) }),
  handler: (a, c) => callNext(a, c.params.id, c.body.user_ids),
});
r({
  method: "POST",
  path: "/interview-drives/{id}/rotate-token",
  operationId: "rotateDriveToken",
  secretResponse: true,
  summary: "New QR check-in link (the old one stops working)",
  scope: "write",
  body: dry,
  handler: async (a, c) =>
    c.body.dry_run
      ? { dry_run: true, would: "issue a new check-in link and stop the old one" }
      : rotateDriveToken(a, c.params.id),
});
r({
  method: "POST",
  path: "/interview-drives/{id}/status",
  operationId: "setDriveStatus",
  summary: "Open or close a drive",
  scope: "write",
  body: z.object({ status: z.enum(["open", "closed"]), dry_run: z.boolean().default(false) }),
  handler: (a, c) => setDriveStatus(a, c.params.id, c.body.status, c.body.dry_run),
});

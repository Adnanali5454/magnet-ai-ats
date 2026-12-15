/* eslint-disable @typescript-eslint/no-explicit-any */
/** Phase 3 part A MCP tools: interviews, slots, panel kit, scorecards, debrief, availability, drives. Docs: docs/mcp-tools/interviews.md. */
import { z } from "zod";
import { actorFromAuth } from "../../ats/actor";
import type { Actor } from "../../ats/ctx";
import {
  AvailabilityInput,
  getAvailability,
  listInterviewers,
  saveAvailability,
} from "../../interviews/availability";
import {
  DriveInput,
  callNext,
  createDrive,
  driveBoard,
  listDrives,
  registerWalkIn,
  rotateDriveToken,
  setDriveStatus,
} from "../../interviews/drives";
import { interviewerAnalytics } from "../../interviews/analytics";
import { DebriefNoteInput, getDebrief, getPanelKit, saveDebriefNote } from "../../interviews/kit";
import {
  AmendInput,
  ScorecardInput,
  amendScorecard,
  getMyScorecard,
  listScorecards,
  saveScorecard,
} from "../../interviews/scorecards";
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
} from "../../interviews/service";
import { registerMcpTool, SCOPE_READ, SCOPE_WRITE, type ToolContext } from "../registry";

const dry_run = z
  .boolean()
  .default(true)
  .describe("true (default) only shows what would happen; set false to do it");
const uuid = z.string().uuid();
const GROUP = "interviews";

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
/** `would` runs when dry_run is true (default); services that know dry_run get it passed, others get a plain description. */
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
  name: "interviews_list",
  title: "List interviews",
  description:
    "Interviews in a date range or by job, candidate, application or status. Names follow blind mode. Interviewers see only interviews they sit on.",
  shape: {
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
    status: z.string().optional(),
    job_id: z.string().optional(),
    candidate_id: z.string().optional(),
    application_id: z.string().optional(),
    mine: z.boolean().optional(),
    limit: z.number().int().min(1).max(500).optional(),
  },
  run: async (a, x) => ({ items: await listInterviews(a, x) }),
});
read({
  name: "interviews_get",
  title: "Get an interview",
  description:
    "One interview with panel, status and the candidate's self-schedule link (staff only).",
  shape: { interview_id: uuid },
  run: (a, x) => getInterview(a, x.interview_id),
});
read({
  name: "interviews_find_slots",
  title: "Find open interview times",
  description:
    "Times when all required people (and enough of a round robin pool) are free, with working hours, buffers, load limits and calendars respected.",
  shape: {
    duration_min: z.number().int().min(10).max(480).default(45),
    participants: z.array(uuid).max(12).default([]),
    pool: z.array(uuid).max(30).default([]),
    pool_size: z.number().int().min(1).max(5).default(1),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
    limit: z.number().int().min(1).max(200).default(30),
  },
  run: (a, x) => findSlotsFor(a, x),
});
write({
  name: "interviews_schedule",
  title: "Schedule an interview",
  description:
    "Creates an interview: mode fixed (book `start` now), self_schedule (send the candidate a link) or propose (offer `slots`). The candidate gets the invite by e-mail or WhatsApp. Recording happens only if the candidate agrees.",
  shape: CreateInput.omit({ dry_run: true }).shape,
  would: (a, x) => createInterview(a, { ...x, dry_run: true } as any),
  run: (a, x) => createInterview(a, { ...x, dry_run: false } as any),
});
write({
  name: "interviews_book",
  title: "Book or reschedule an interview",
  description:
    "Moves an interview to a time (same rules as the candidate page; override for Admin and Recruiter).",
  shape: { interview_id: uuid, ...BookInput.omit({ dry_run: true }).shape },
  would: (a, x) => bookInterview(a, x.interview_id, { ...x, dry_run: true }),
  run: (a, x) => bookInterview(a, x.interview_id, { ...x, dry_run: false }),
});
write({
  name: "interviews_cancel",
  title: "Cancel an interview",
  description: "Cancels and tells the candidate and the panel.",
  shape: { interview_id: uuid, reason: z.string().max(300).optional() },
  would: (a, x) => cancelByStaff(a, x.interview_id, { reason: x.reason, dry_run: true }),
  run: (a, x) => cancelByStaff(a, x.interview_id, { reason: x.reason, dry_run: false }),
});
write({
  name: "interviews_complete",
  title: "Mark an interview done",
  description: "Marks a scheduled interview as completed.",
  shape: { interview_id: uuid },
  would: (a, x) => completeInterview(a, x.interview_id, { dry_run: true }),
  run: (a, x) => completeInterview(a, x.interview_id, { dry_run: false }),
});
write({
  name: "interviews_mark_no_show",
  title: "Mark a no show",
  description:
    "Marks the candidate or an interviewer as a no show. The candidate gets a follow up with a new link.",
  shape: { interview_id: uuid, ...NoShowInput.omit({ dry_run: true }).shape },
  would: (a, x) => markNoShow(a, x.interview_id, { ...x, dry_run: true }),
  run: (a, x) => markNoShow(a, x.interview_id, { ...x, dry_run: false }),
});
write({
  name: "interviews_resend_link",
  title: "Send the schedule link again",
  description:
    "Sends the candidate the self-schedule link (or the confirmation) again and extends the link.",
  shape: { interview_id: uuid },
  run: (a, x) => resendLink(a, x.interview_id),
});
read({
  name: "interviews_panel_kit",
  title: "Panel kit",
  description:
    "Candidate summary, resume link, rubric, suggested questions and previous round notes for an interview.",
  shape: { interview_id: uuid },
  run: (a, x) => getPanelKit(a, x.interview_id),
});
read({
  name: "scorecards_get_mine",
  title: "My scorecard",
  description:
    "Your own scorecard and the criteria for an interview. Other scorecards stay hidden until you submit yours.",
  shape: { interview_id: uuid },
  run: (a, x) => getMyScorecard(a, x.interview_id),
});
write({
  name: "scorecards_save",
  title: "Save or submit my scorecard",
  description:
    "Saves your scorecard as a draft or submits it (submit=true locks it). A person must write the ratings: AI drafts are separate and never submitted for you.",
  shape: { interview_id: uuid, ...ScorecardInput.omit({ dry_run: true }).shape },
  would: (a, x) => saveScorecard(a, x.interview_id, { ...x, dry_run: true }),
  run: (a, x) => saveScorecard(a, x.interview_id, { ...x, dry_run: false }),
});
read({
  name: "scorecards_list",
  title: "All scorecards of an interview",
  description:
    "Hidden for panel members until they have submitted their own. Every read is audited.",
  shape: { interview_id: uuid },
  run: (a, x) => listScorecards(a, x.interview_id),
});
write({
  name: "scorecards_amend",
  title: "Amend a submitted scorecard",
  description: "Changes a submitted scorecard with a reason. Old and new versions are kept.",
  shape: { scorecard_id: uuid, ...AmendInput.omit({ dry_run: true }).shape },
  would: (a, x) => amendScorecard(a, x.scorecard_id, { ...x, dry_run: true }),
  run: (a, x) => amendScorecard(a, x.scorecard_id, { ...x, dry_run: false }),
});
read({
  name: "interviews_debrief",
  title: "Debrief",
  description:
    "Submitted scorecards side by side with agreement and the human decision notes for an application.",
  shape: { application_id: uuid, stage_id: uuid.optional() },
  run: (a, x) => getDebrief(a, x.application_id, x.stage_id),
});
write({
  name: "interviews_save_debrief_note",
  title: "Write a debrief decision note",
  description:
    "Records the human decision (hire, no_hire, undecided) with a note. AI never writes this.",
  shape: { application_id: uuid, ...DebriefNoteInput.omit({ dry_run: true }).shape },
  would: (a, x) => saveDebriefNote(a, x.application_id, { ...x, dry_run: true }),
  run: (a, x) => saveDebriefNote(a, x.application_id, { ...x, dry_run: false }),
});
read({
  name: "interviewers_list",
  title: "List interviewers",
  description: "People who can sit on a panel, with this week's load.",
  run: async (a) => ({ items: await listInterviewers(a) }),
});
read({
  name: "interviewers_get_availability",
  title: "Get availability",
  description:
    "Working hours, buffers and load limits of a person (yours when user_id is omitted).",
  shape: { user_id: uuid.optional() },
  run: (a, x) => getAvailability(a, x.user_id),
});
write({
  name: "interviewers_set_availability",
  title: "Set availability",
  description:
    "Saves working hours, buffers, load limits and calendar of a person (yours when user_id is omitted).",
  shape: { user_id: uuid.optional(), ...AvailabilityInput.omit({ dry_run: true }).shape },
  would: (a, x) => saveAvailability(a, x.user_id, { ...x, dry_run: true } as any),
  run: (a, x) => saveAvailability(a, x.user_id, { ...x, dry_run: false } as any),
});
read({
  name: "interviews_analytics",
  title: "Interviewer analytics",
  description:
    "Scorecards submitted, time to submit, leniency versus the panel and question coverage per interviewer.",
  shape: {
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
  },
  run: (a, x) => interviewerAnalytics(a, x),
});
read({
  name: "drives_list",
  title: "List walk-in drives",
  description: "Drives with registered and checked-in counts.",
  shape: { status: z.enum(["open", "closed"]).optional() },
  run: async (a, x) => ({ items: await listDrives(a, x) }),
});
read({
  name: "drives_board",
  title: "Drive board",
  description: "Counts and the token queue of a drive (names follow blind mode).",
  shape: { drive_id: uuid },
  run: (a, x) => driveBoard(a, x.drive_id),
});
write({
  name: "drives_create",
  title: "Create a walk-in drive",
  description: "Creates bulk slots, a token queue and a QR check-in link (shown once).",
  shape: DriveInput.omit({ dry_run: true }).shape,
  would: (a, x) => createDrive(a, { ...x, dry_run: true }),
  run: (a, x) => createDrive(a, { ...x, dry_run: false }),
});
write({
  name: "drives_register_walk_in",
  title: "Register a walk-in",
  description: "Adds an application to a drive; it gets the next queue token.",
  shape: { drive_id: uuid, application_id: uuid, slot_id: uuid.optional() },
  run: (a, x) => registerWalkIn(a, x.drive_id, x.application_id, x.slot_id),
});
write({
  name: "drives_call_next",
  title: "Call the next walk-in",
  description: "Calls the next checked-in person to the chosen interviewers.",
  shape: { drive_id: uuid, user_ids: z.array(uuid).min(1).max(6) },
  run: (a, x) => callNext(a, x.drive_id, x.user_ids),
});
write({
  name: "drives_rotate_token",
  title: "New check-in link",
  description: "Issues a new QR check-in link and stops the old one.",
  shape: { drive_id: uuid },
  run: (a, x) => rotateDriveToken(a, x.drive_id),
});
write({
  name: "drives_set_status",
  title: "Open or close a drive",
  description: "Opens or closes a walk-in drive.",
  shape: { drive_id: uuid, status: z.enum(["open", "closed"]) },
  would: (a, x) => setDriveStatus(a, x.drive_id, x.status, true),
  run: (a, x) => setDriveStatus(a, x.drive_id, x.status, false),
});

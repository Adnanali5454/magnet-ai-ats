/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Phase 6 part C resources: campus and bulk hiring (colleges, TPO links, drives, students, bulk tools, results) and the AI pre-screen.
 * Thin: validation here, rules in src/server/campus and src/server/prescreen. Docs: docs/CAMPUS.md, docs/PRESCREEN.md, docs/mcp-tools/campus.md.
 * Publishing results and confirming offers need the signed-in web app (a person); everything else works for an API key with dry_run.
 */
import { z } from "zod";
import { created, dry, isSession, routeIn } from "./p4-kit";
import { E } from "../ats/ctx";
import {
  CollegeInput,
  CollegePatch,
  ContactInput,
  addContact,
  createCollege,
  getCollege,
  listColleges,
  removeContact,
  updateCollege,
} from "../campus/colleges";
import { issueTpoLink, listTpoLinks, revokeTpoLinks } from "../campus/tpo";
import {
  CampusDriveInput,
  CampusDrivePatch,
  createCampusDrive,
  enableWalkIn,
  getCampusDrive,
  listCampusDrives,
  setCampusDriveStatus,
  updateCampusDrive,
} from "../campus/drive";
import { DRIVE_STATUSES } from "../campus/common";
import {
  StudentRow,
  addStudent,
  approveStudents,
  listStudents,
  setDecision,
  withdrawStudent,
} from "../campus/students";
import {
  MicrositeInput,
  generateMicrosite,
  publishMicrosite,
  talkMaterial,
  updateMicrosite,
} from "../campus/microsite";
import { callNextStudent, liveDashboard, walkInStudent } from "../campus/dashboard";
import {
  InviteBatchInput,
  LettersInput,
  OfferBatchInput,
  ScheduleBatchInput,
  StageMessageInput,
  confirmInvites,
  confirmOffers,
  confirmSchedule,
  listBatches,
  previewInvites,
  previewLetters,
  previewOffers,
  previewSchedule,
  previewStageMessage,
} from "../campus/bulk";
import { ResultRule, closeTesting, confirmResults, previewResults } from "../campus/results";
import {
  ReviewInput,
  StartInput,
  listPrescreens,
  getPrescreen,
  reviewPrescreen,
  setChannel,
  startPrescreen,
} from "../prescreen/service";

const r = routeIn("Campus");
const p = routeIn("Pre-screen");
const dr = (c: any) => ({ dryRun: !!c.body?.dry_run });
const confirmBody = z.object({ batch_id: z.string().uuid(), preview_hash: z.string().length(64) });

// ---- colleges and TPOs ------------------------------------------------------------------------------------------------------------
r({
  method: "GET",
  path: "/campus/colleges",
  operationId: "listColleges",
  summary: "The college directory with drive and student counts",
  scope: "read",
  query: z.object({ q: z.string().max(100).optional(), tier: z.string().max(10).optional() }),
  handler: (a, c) => listColleges(a, c.query),
});
r({
  method: "POST",
  path: "/campus/colleges",
  operationId: "createCollege",
  summary: "Add a college",
  scope: "write",
  body: CollegeInput.and(dry),
  handler: async (a, c) => {
    const { dry_run, ...i } = c.body;
    const out = await createCollege(a, i, { dryRun: dry_run });
    return dry_run ? out : created(out);
  },
});
r({
  method: "GET",
  path: "/campus/colleges/{id}",
  operationId: "getCollege",
  summary:
    "One college with its contacts and past drives. Contact details need the contact privilege",
  scope: "read",
  handler: (a, c) => getCollege(a, c.params.id),
});
r({
  method: "PATCH",
  path: "/campus/colleges/{id}",
  operationId: "updateCollege",
  summary: "Change a college (tier, MoU, notes)",
  scope: "write",
  body: CollegePatch.extend({ dry_run: z.boolean().default(false) }),
  handler: (a, c) => {
    const { dry_run, ...i } = c.body;
    return updateCollege(a, c.params.id, i, { dryRun: dry_run });
  },
});
r({
  method: "POST",
  path: "/campus/colleges/{id}/contacts",
  operationId: "addCollegeContact",
  summary: "Add a placement officer or coordinator",
  scope: "write",
  body: ContactInput.and(dry),
  handler: async (a, c) => {
    const { dry_run, ...i } = c.body;
    const out = await addContact(a, c.params.id, i, { dryRun: dry_run });
    return dry_run ? out : created(out);
  },
});
r({
  method: "POST",
  path: "/campus/contacts/{id}/remove",
  operationId: "removeCollegeContact",
  summary: "Stop a contact from using the portal",
  scope: "write",
  body: dry.default({ dry_run: false }),
  handler: (a, c) => removeContact(a, c.params.id, dr(c)),
});
r({
  method: "POST",
  path: "/campus/contacts/{id}/portal-link",
  operationId: "issueTpoLink",
  secretResponse: true,
  summary: "Make a portal magic link for a placement officer. The link is shown once",
  scope: "write",
  body: z
    .object({
      days: z.number().int().min(1).max(60).optional(),
      dry_run: z.boolean().default(false),
    })
    .default({ dry_run: false }),
  handler: (a, c) =>
    issueTpoLink(a, c.params.id, { days: c.body?.days, dryRun: !!c.body?.dry_run }),
});
r({
  method: "POST",
  path: "/campus/contacts/{id}/revoke-links",
  operationId: "revokeTpoLinks",
  summary: "Revoke every open portal link of a contact",
  scope: "write",
  body: dry.default({ dry_run: false }),
  handler: (a, c) => revokeTpoLinks(a, c.params.id, dr(c)),
});
r({
  method: "GET",
  path: "/campus/colleges/{id}/portal-links",
  operationId: "listTpoLinks",
  summary: "Portal links of a college (never the link itself)",
  scope: "read",
  handler: (a, c) => listTpoLinks(a, c.params.id),
});

// ---- drives -----------------------------------------------------------------------------------------------------------------------
r({
  method: "GET",
  path: "/campus/drives",
  operationId: "listCampusDrives",
  summary: "Campus drives with registered and selected counts",
  scope: "read",
  query: z.object({
    college_id: z.string().uuid().optional(),
    status: z.enum(DRIVE_STATUSES).optional(),
  }),
  handler: (a, c) => listCampusDrives(a, c.query),
});
r({
  method: "POST",
  path: "/campus/drives",
  operationId: "createCampusDrive",
  summary: "Create a campus drive for a college and a job, with stages",
  scope: "write",
  body: CampusDriveInput.and(dry),
  handler: async (a, c) => {
    const { dry_run, ...i } = c.body;
    const out = await createCampusDrive(a, i, { dryRun: dry_run });
    return dry_run ? out : created(out);
  },
});
r({
  method: "GET",
  path: "/campus/drives/{id}",
  operationId: "getCampusDrive",
  summary: "One drive with its stages and microsite text",
  scope: "read",
  handler: (a, c) => getCampusDrive(a, c.params.id),
});
r({
  method: "PATCH",
  path: "/campus/drives/{id}",
  operationId: "updateCampusDrive",
  summary: "Change a drive (dates, test, venue, TPO approval)",
  scope: "write",
  body: CampusDrivePatch.extend({ dry_run: z.boolean().default(false) }),
  handler: (a, c) => {
    const { dry_run, ...i } = c.body;
    return updateCampusDrive(a, c.params.id, i, { dryRun: dry_run });
  },
});
r({
  method: "POST",
  path: "/campus/drives/{id}/status",
  operationId: "setCampusDriveStatus",
  summary:
    "Move a drive along: registration_open, testing, results, closed. Moving to results collects scores and settles no-shows",
  scope: "write",
  body: z.object({ status: z.enum(DRIVE_STATUSES), dry_run: z.boolean().default(false) }),
  handler: (a, c) => setCampusDriveStatus(a, c.params.id, c.body.status, dr(c)),
});
r({
  method: "POST",
  path: "/campus/drives/{id}/close-testing",
  operationId: "closeCampusTesting",
  summary: "Collect test scores and mark students who never opened the test. Safe to run again",
  scope: "write",
  body: dry.default({ dry_run: false }),
  handler: async (a, c) =>
    c.body?.dry_run
      ? { dry_run: true, would: "collect scores and settle no-shows" }
      : closeTesting(a, c.params.id),
});
r({
  method: "GET",
  path: "/campus/drives/{id}/dashboard",
  operationId: "campusDashboard",
  summary: "Live numbers for the day: registrations, test progress, check-ins, the queue",
  scope: "read",
  handler: (a, c) => liveDashboard(a, c.params.id),
});

// ---- students ---------------------------------------------------------------------------------------------------------------------
r({
  method: "GET",
  path: "/campus/drives/{id}/students",
  operationId: "listCampusStudents",
  summary: "Students of a drive. Names follow blind mode; e-mail needs the contact privilege",
  scope: "read",
  query: z.object({
    status: z.string().max(20).optional(),
    q: z.string().max(100).optional(),
    approved: z.enum(["true", "false"]).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(200),
    offset: z.coerce.number().int().min(0).default(0),
  }),
  handler: (a, c) =>
    listStudents(a, c.params.id, {
      ...c.query,
      approved: c.query.approved == null ? undefined : c.query.approved === "true",
    }),
});
r({
  method: "POST",
  path: "/campus/drives/{id}/students",
  operationId: "addCampusStudent",
  summary: "Add one student (a repeat person is not added twice)",
  scope: "write",
  body: StudentRow.and(dry),
  handler: async (a, c) => {
    const { dry_run, ...i } = c.body;
    const out = await addStudent(a, c.params.id, i, { dryRun: dry_run });
    return dry_run ? out : created(out);
  },
});
r({
  method: "POST",
  path: "/campus/drives/{id}/students/approve",
  operationId: "approveCampusStudents",
  summary:
    "Approve students waiting for a go-ahead; include_late lets late registrants in on purpose",
  scope: "write",
  body: z.object({
    student_ids: z.array(z.string().uuid()).max(5000).optional(),
    all_pending: z.boolean().optional(),
    include_late: z.boolean().optional(),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) => {
    const { dry_run, ...i } = c.body;
    return approveStudents(a, c.params.id, i, { dryRun: dry_run });
  },
});
r({
  method: "POST",
  path: "/campus/students/{id}/withdraw",
  operationId: "withdrawCampusStudent",
  summary: "Mark a student as withdrawn",
  scope: "write",
  body: dry.default({ dry_run: false }),
  handler: (a, c) => withdrawStudent(a, c.params.id, dr(c)),
});
r({
  method: "POST",
  path: "/campus/drives/{id}/decisions",
  operationId: "setCampusDecisions",
  summary: "A person's own decision for some students, before results are published",
  scope: "write",
  body: z.object({
    student_ids: z.array(z.string().uuid()).min(1).max(5000),
    result_status: z.enum(["shortlisted", "waitlisted", "not_selected"]),
    note: z.string().max(300).optional(),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) => {
    const { dry_run, ...i } = c.body;
    return setDecision(a, c.params.id, i, { dryRun: dry_run });
  },
});

// ---- microsite and talk material ----------------------------------------------------------------------------------------------------
r({
  method: "POST",
  path: "/campus/drives/{id}/microsite/generate",
  operationId: "generateCampusMicrosite",
  summary: "Write the drive page text from the job and the drive. Edit it, then publish",
  scope: "write",
  body: dry.default({ dry_run: false }),
  handler: (a, c) => generateMicrosite(a, c.params.id, dr(c)),
});
r({
  method: "PUT",
  path: "/campus/drives/{id}/microsite",
  operationId: "updateCampusMicrosite",
  summary: "Edit the drive page text",
  scope: "write",
  body: MicrositeInput.extend({ dry_run: z.boolean().default(false) }),
  handler: (a, c) => {
    const { dry_run, ...i } = c.body;
    return updateMicrosite(a, c.params.id, i, { dryRun: dry_run });
  },
});
r({
  method: "POST",
  path: "/campus/drives/{id}/microsite/publish",
  operationId: "publishCampusMicrosite",
  summary: "Publish or take down the public drive page and its registration form",
  scope: "write",
  body: z.object({ published: z.boolean(), dry_run: z.boolean().default(false) }),
  handler: (a, c) => publishMicrosite(a, c.params.id, c.body.published, dr(c)),
});
r({
  method: "GET",
  path: "/campus/drives/{id}/talk",
  operationId: "campusTalkMaterial",
  summary: "Pre-placement talk material: slides with notes and a handout, from the job",
  scope: "read",
  handler: (a, c) => talkMaterial(a, c.params.id),
});

// ---- walk-ins, check-in and the queue (Phase 3 walk-in drive) ---------------------------------------------------------------------
r({
  method: "POST",
  path: "/campus/drives/{id}/walk-in/setup",
  operationId: "setupCampusWalkIn",
  secretResponse: true,
  summary:
    "Set up slots, the QR check-in link and the token queue for the day. The check-in link is shown once",
  scope: "write",
  body: z.object({
    slot_minutes: z.number().int().min(5).max(120).optional(),
    capacity_per_slot: z.number().int().min(1).max(50).optional(),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) => enableWalkIn(a, c.params.id, c.body, dr(c)),
});
r({
  method: "POST",
  path: "/campus/drives/{id}/walk-in",
  operationId: "campusWalkIn",
  summary:
    "Register a walk-in (a registered student, or a new person at the desk) and give a queue token",
  scope: "write",
  body: z.object({
    student_id: z.string().uuid().optional(),
    student: StudentRow.optional(),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) => walkInStudent(a, c.params.id, c.body, dr(c)),
});
r({
  method: "POST",
  path: "/campus/drives/{id}/call-next",
  operationId: "campusCallNext",
  summary: "Call the next checked-in person to a panel",
  scope: "write",
  body: z.object({ user_ids: z.array(z.string().uuid()).min(1).max(6) }),
  handler: (a, c) => callNextStudent(a, c.params.id, c.body.user_ids),
});

// ---- bulk tools: preview, then confirm ----------------------------------------------------------------------------------------------
r({
  method: "POST",
  path: "/campus/drives/{id}/invites/preview",
  operationId: "previewCampusInvites",
  summary: "Bulk test invites: who would be invited and who is held back (late, not approved)",
  scope: "write",
  body: InviteBatchInput.extend({ dry_run: z.boolean().default(false) }),
  handler: (a, c) => {
    const { dry_run, ...i } = c.body;
    return previewInvites(a, c.params.id, i, { dryRun: dry_run });
  },
});
r({
  method: "POST",
  path: "/campus/drives/{id}/invites/confirm",
  operationId: "confirmCampusInvites",
  summary: "Send the previewed invites. Needs the batch id and preview hash",
  scope: "write",
  body: confirmBody.extend({ dry_run: z.boolean().default(false) }),
  handler: (a, c) => confirmInvites(a, c.params.id, c.body, dr(c)),
});
r({
  method: "POST",
  path: "/campus/drives/{id}/schedule/preview",
  operationId: "previewCampusSchedule",
  summary:
    "Bulk interview scheduling: shortlisted students are spread over panels and rooms, slot after slot",
  scope: "write",
  body: ScheduleBatchInput.extend({ dry_run: z.boolean().default(false) }),
  handler: (a, c) => {
    const { dry_run, ...i } = c.body;
    return previewSchedule(a, c.params.id, i, { dryRun: dry_run });
  },
});
r({
  method: "POST",
  path: "/campus/drives/{id}/schedule/confirm",
  operationId: "confirmCampusSchedule",
  summary: "Book the previewed interviews (conflicts are reported per student)",
  scope: "write",
  body: confirmBody.extend({ dry_run: z.boolean().default(false) }),
  handler: (a, c) => confirmSchedule(a, c.params.id, c.body, dr(c)),
});
r({
  method: "POST",
  path: "/campus/drives/{id}/messages/preview",
  operationId: "previewCampusMessages",
  summary:
    "Bulk message to one stage: makes a bulk send in the communication hub, which a person confirms there",
  scope: "write",
  body: StageMessageInput.extend({ dry_run: z.boolean().default(false) }),
  handler: (a, c) => {
    const { dry_run, ...i } = c.body;
    return previewStageMessage(a, c.params.id, i, { dryRun: dry_run });
  },
});
r({
  method: "POST",
  path: "/campus/drives/{id}/letters/preview",
  operationId: "previewCampusLetters",
  summary:
    "Bulk status letters for published results: one bulk send per result, from approved templates",
  scope: "write",
  body: LettersInput.and(z.object({ dry_run: z.boolean().default(false) })),
  handler: (a, c) => {
    const { dry_run, ...i } = c.body;
    return previewLetters(a, c.params.id, i as any, { dryRun: dry_run });
  },
});
r({
  method: "POST",
  path: "/campus/drives/{id}/results/preview",
  operationId: "previewCampusResults",
  summary: "Propose the shortlist from a cut-off. Nothing is published",
  scope: "write",
  body: ResultRule.extend({ dry_run: z.boolean().default(false) }),
  handler: (a, c) => {
    const { dry_run, ...i } = c.body;
    return previewResults(a, c.params.id, i, { dryRun: dry_run });
  },
});
r({
  method: "POST",
  path: "/campus/drives/{id}/results/confirm",
  operationId: "confirmCampusResults",
  summary:
    "Publish the previewed results. A person in the web app only. Never rejects an application",
  scope: "write",
  body: confirmBody.extend({ dry_run: z.boolean().default(false) }),
  handler: (a, c) =>
    confirmResults(a, c.params.id, c.body, { dryRun: c.body.dry_run, viaSession: isSession(c) }),
});
r({
  method: "POST",
  path: "/campus/drives/{id}/offers/preview",
  operationId: "previewCampusOffers",
  summary: "Bulk offers: a draft offer per shortlisted student, each to go to the approval chain",
  scope: "write",
  body: OfferBatchInput.extend({ dry_run: z.boolean().default(false) }),
  handler: (a, c) => {
    const { dry_run, ...i } = c.body;
    return previewOffers(a, c.params.id, i, { dryRun: dry_run });
  },
});
r({
  method: "POST",
  path: "/campus/drives/{id}/offers/confirm",
  operationId: "confirmCampusOffers",
  summary:
    "Create and submit the previewed offers to the approval chain. A person in the web app only",
  scope: "write",
  body: confirmBody.extend({ dry_run: z.boolean().default(false) }),
  handler: (a, c) =>
    confirmOffers(a, c.params.id, c.body, { dryRun: c.body.dry_run, viaSession: isSession(c) }),
});
r({
  method: "GET",
  path: "/campus/drives/{id}/batches",
  operationId: "listCampusBatches",
  summary: "Bulk actions already previewed or done for a drive",
  scope: "read",
  handler: (a, c) => listBatches(a, c.params.id),
});

// ---- the AI pre-screen ----------------------------------------------------------------------------------------------------------
p({
  method: "GET",
  path: "/prescreens",
  operationId: "listPrescreens",
  summary: "Pre-screens with their status and the software's score. A person reviews each",
  scope: "read",
  query: z.object({
    job_id: z.string().uuid().optional(),
    status: z.string().max(20).optional(),
    review_status: z.string().max(20).optional(),
    limit: z.coerce.number().int().min(1).max(300).default(100),
  }),
  handler: (a, c) => listPrescreens(a, c.query),
});
p({
  method: "POST",
  path: "/prescreens",
  operationId: "startPrescreen",
  summary:
    "Invite a candidate to a WhatsApp or voice pre-screen. Consent comes first; opt-outs are applied. dry_run shows the questions and the invitation",
  scope: "write",
  body: StartInput.and(dry),
  handler: async (a, c) => {
    const { dry_run, ...i } = c.body;
    const out = await startPrescreen(a, i, { dryRun: dry_run });
    return dry_run ? out : created(out);
  },
});
p({
  method: "GET",
  path: "/prescreens/{id}",
  operationId: "getPrescreen",
  summary:
    "One pre-screen: questions, answers, the score with criteria, evidence, model version and time, flags and the review",
  scope: "read",
  handler: (a, c) => getPrescreen(a, c.params.id),
});
p({
  method: "POST",
  path: "/prescreens/{id}/review",
  operationId: "reviewPrescreen",
  summary:
    "A person accepts the result or overrides it with a reason. Moves nothing in the pipeline",
  scope: "write",
  body: ReviewInput.and(dry),
  handler: (a, c) => {
    const { dry_run, ...i } = c.body;
    return reviewPrescreen(a, c.params.id, i, { dryRun: dry_run });
  },
});
p({
  method: "PUT",
  path: "/prescreens/channels/{channel}",
  operationId: "setPrescreenChannel",
  summary:
    "Switch the WhatsApp or the voice pre-screen on or off. Magnet Admin only, from the web app",
  scope: "write",
  body: z.object({ on: z.boolean() }),
  handler: (a, c) => {
    if (!isSession(c)) throw E.forbidden("A Magnet Admin switches this in the Magnet app");
    return setChannel(a, c.params.channel === "voice" ? "voice" : "whatsapp", c.body.on);
  },
});

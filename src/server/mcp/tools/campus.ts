/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Phase 6 part C MCP tools: campus and bulk hiring, and the AI pre-screen. Reads are plain; every write has dry_run (default true).
 * Publishing results and confirming offers are NOT here: a person does those in the web app. Docs: docs/mcp-tools/campus.md.
 */
import { z } from "zod";
import { mcpGroup, uuid } from "./p4-kit";
import {
  CollegeInput,
  CollegePatch,
  ContactInput,
  addContact,
  createCollege,
  getCollege,
  listColleges,
  updateCollege,
} from "../../campus/colleges";
import { issueTpoLink, revokeTpoLinks } from "../../campus/tpo";
import {
  CampusDriveInput,
  CampusDrivePatch,
  createCampusDrive,
  enableWalkIn,
  getCampusDrive,
  listCampusDrives,
  setCampusDriveStatus,
  updateCampusDrive,
} from "../../campus/drive";
import { DRIVE_STATUSES } from "../../campus/common";
import {
  StudentRow,
  addStudent,
  approveStudents,
  listStudents,
  setDecision,
} from "../../campus/students";
import { generateMicrosite, publishMicrosite, talkMaterial } from "../../campus/microsite";
import { liveDashboard, walkInStudent } from "../../campus/dashboard";
import {
  InviteBatchInput,
  LettersInput,
  OfferBatchInput,
  ScheduleBatchInput,
  StageMessageInput,
  confirmInvites,
  confirmSchedule,
  listBatches,
  previewInvites,
  previewLetters,
  previewOffers,
  previewSchedule,
  previewStageMessage,
} from "../../campus/bulk";
import { ResultRule, closeTesting, previewResults } from "../../campus/results";
import {
  ReviewInput,
  StartInput,
  getPrescreen,
  listPrescreens,
  reviewPrescreen,
  startPrescreen,
} from "../../prescreen/service";

const { read, write } = mcpGroup("campus");
const confirmShape = { batch_id: uuid, preview_hash: z.string().length(64) };

read({
  name: "campus_colleges_list",
  title: "College directory",
  description: "Colleges with drive and student counts.",
  shape: { q: z.string().max(100).optional(), tier: z.string().max(10).optional() },
  run: (a, x) => listColleges(a, x),
});
read({
  name: "campus_college_get",
  title: "One college",
  description: "A college with its contacts and past drives.",
  shape: { college_id: uuid },
  run: (a, x) => getCollege(a, x.college_id),
});
read({
  name: "campus_drives_list",
  title: "Campus drives",
  description: "Drives with registered and selected counts.",
  shape: { college_id: uuid.optional(), status: z.enum(DRIVE_STATUSES).optional() },
  run: (a, x) => listCampusDrives(a, x),
});
read({
  name: "campus_drive_get",
  title: "One campus drive",
  description: "A drive with its stages and the drive page text.",
  shape: { drive_id: uuid },
  run: (a, x) => getCampusDrive(a, x.drive_id),
});
read({
  name: "campus_dashboard",
  title: "Live drive dashboard",
  description: "Registrations, test progress, check-ins and the queue right now.",
  shape: { drive_id: uuid },
  run: (a, x) => liveDashboard(a, x.drive_id),
});
read({
  name: "campus_students_list",
  title: "Students of a drive",
  description:
    "Students with status and score. Names follow blind mode; e-mail needs the contact privilege.",
  shape: {
    drive_id: uuid,
    status: z.string().max(20).optional(),
    q: z.string().max(100).optional(),
    limit: z.number().int().min(1).max(500).optional(),
  },
  run: (a, x) => listStudents(a, x.drive_id, { status: x.status, q: x.q, limit: x.limit }),
});
read({
  name: "campus_talk_material",
  title: "Pre-placement talk material",
  description: "Slides with notes and a handout made from the job.",
  shape: { drive_id: uuid },
  run: (a, x) => talkMaterial(a, x.drive_id),
});
read({
  name: "campus_batches_list",
  title: "Bulk actions of a drive",
  description: "Previewed and finished bulk actions.",
  shape: { drive_id: uuid },
  run: (a, x) => listBatches(a, x.drive_id),
});

write({
  name: "campus_college_create",
  title: "Add a college",
  description: "Adds a college to the directory.",
  shape: CollegeInput.shape,
  run: (a, x, dryRun) => createCollege(a, x as any, { dryRun }),
});
write({
  name: "campus_college_update",
  title: "Change a college",
  description: "Changes tier, MoU, notes or place.",
  shape: { college_id: uuid, ...CollegePatch.shape },
  run: (a, { college_id, ...p }, dryRun) => updateCollege(a, college_id, p as any, { dryRun }),
});
write({
  name: "campus_contact_add",
  title: "Add a placement officer",
  description: "Adds a TPO or coordinator to a college.",
  shape: { college_id: uuid, ...ContactInput.shape },
  run: (a, { college_id, ...c }, dryRun) => addContact(a, college_id, c as any, { dryRun }),
});
write({
  name: "campus_tpo_link_issue",
  title: "Make a TPO portal link",
  description: "Makes a magic link for a placement officer. The link is shown once in the answer.",
  shape: { contact_id: uuid, days: z.number().int().min(1).max(60).optional() },
  run: (a, x, dryRun) => issueTpoLink(a, x.contact_id, { days: x.days, dryRun }),
});
write({
  name: "campus_tpo_links_revoke",
  title: "Revoke TPO links",
  description: "Revokes every open portal link of a contact.",
  shape: { contact_id: uuid },
  run: (a, x, dryRun) => revokeTpoLinks(a, x.contact_id, { dryRun }),
});
write({
  name: "campus_drive_create",
  title: "Create a campus drive",
  description:
    "Creates a drive for a college and a job with stages (registration, test, interview, results).",
  shape: CampusDriveInput.shape,
  run: (a, x, dryRun) => createCampusDrive(a, x as any, { dryRun }),
});
write({
  name: "campus_drive_update",
  title: "Change a campus drive",
  description: "Changes dates, venue, the test or TPO approval.",
  shape: { drive_id: uuid, ...CampusDrivePatch.shape },
  run: (a, { drive_id, ...p }, dryRun) => updateCampusDrive(a, drive_id, p as any, { dryRun }),
});
write({
  name: "campus_drive_status_set",
  title: "Move a drive along",
  description:
    "registration_open, testing, results or closed. Moving to results collects test scores and settles no-shows.",
  shape: { drive_id: uuid, status: z.enum(DRIVE_STATUSES) },
  run: (a, x, dryRun) => setCampusDriveStatus(a, x.drive_id, x.status, { dryRun }),
});
write({
  name: "campus_testing_close",
  title: "Collect scores and settle no-shows",
  description:
    "Copies finished test scores to the students and marks invited students who never opened the test. Safe to repeat.",
  shape: { drive_id: uuid },
  run: async (a, x, dryRun) =>
    dryRun
      ? { dry_run: true, would: "collect scores and settle no-shows" }
      : closeTesting(a, x.drive_id),
});
write({
  name: "campus_student_add",
  title: "Add a student",
  description: "Adds one student. A repeat person is not added twice.",
  shape: { drive_id: uuid, ...StudentRow.shape },
  run: (a, { drive_id, ...s }, dryRun) => addStudent(a, drive_id, s as any, { dryRun }),
});
write({
  name: "campus_students_approve",
  title: "Approve students",
  description:
    "Lets students in who wait for approval; include_late lets late registrants in on purpose.",
  shape: {
    drive_id: uuid,
    student_ids: z.array(uuid).max(5000).optional(),
    all_pending: z.boolean().optional(),
    include_late: z.boolean().optional(),
  },
  run: (a, { drive_id, ...i }, dryRun) => approveStudents(a, drive_id, i, { dryRun }),
});
write({
  name: "campus_decisions_set",
  title: "Set decisions for students",
  description: "A person's own shortlist decision before results are published.",
  shape: {
    drive_id: uuid,
    student_ids: z.array(uuid).min(1).max(5000),
    result_status: z.enum(["shortlisted", "waitlisted", "not_selected"]),
    note: z.string().max(300).optional(),
  },
  run: (a, { drive_id, ...i }, dryRun) => setDecision(a, drive_id, i, { dryRun }),
});
write({
  name: "campus_microsite_generate",
  title: "Write the drive page",
  description: "Writes the drive page text from the job and the drive.",
  shape: { drive_id: uuid },
  run: (a, x, dryRun) => generateMicrosite(a, x.drive_id, { dryRun }),
});
write({
  name: "campus_microsite_publish",
  title: "Publish or take down the drive page",
  description: "Publishes the public drive page and registration form, or takes it down.",
  shape: { drive_id: uuid, published: z.boolean() },
  run: (a, x, dryRun) => publishMicrosite(a, x.drive_id, x.published, { dryRun }),
});
write({
  name: "campus_walkin_setup",
  title: "Set up walk-in check-in",
  description:
    "Makes slots, the QR check-in link and the token queue for the day. The link is shown once.",
  shape: {
    drive_id: uuid,
    slot_minutes: z.number().int().min(5).max(120).optional(),
    capacity_per_slot: z.number().int().min(1).max(50).optional(),
  },
  run: (a, { drive_id, ...i }, dryRun) => enableWalkIn(a, drive_id, i, { dryRun }),
});
write({
  name: "campus_walkin_register",
  title: "Register a walk-in",
  description: "Gives a registered student, or a new person, a place in the queue and a token.",
  shape: {
    drive_id: uuid,
    student_id: uuid.optional(),
    student: z.object(StudentRow.shape).optional(),
  },
  run: (a, { drive_id, ...i }, dryRun) => walkInStudent(a, drive_id, i, { dryRun }),
});
write({
  name: "campus_invites_preview",
  title: "Preview bulk test invites",
  description:
    "Shows who would get the test and who is held back. With dry_run false it also saves the preview and returns the batch id and hash for the confirm.",
  shape: { drive_id: uuid, ...InviteBatchInput.shape },
  run: (a, { drive_id, ...i }, dryRun) => previewInvites(a, drive_id, i, { dryRun }),
});
write({
  name: "campus_invites_confirm",
  title: "Send the previewed invites",
  description: "Sends the invites of a saved preview. Needs the batch id and the preview hash.",
  shape: { drive_id: uuid, ...confirmShape },
  run: (a, { drive_id, ...i }, dryRun) => confirmInvites(a, drive_id, i, { dryRun }),
});
write({
  name: "campus_schedule_preview",
  title: "Preview bulk interview scheduling",
  description:
    "Spreads shortlisted students over panels and rooms, slot after slot. With dry_run false it saves the preview.",
  shape: { drive_id: uuid, ...ScheduleBatchInput.shape },
  run: (a, { drive_id, ...i }, dryRun) => previewSchedule(a, drive_id, i, { dryRun }),
});
write({
  name: "campus_schedule_confirm",
  title: "Book the previewed interviews",
  description: "Books the interviews of a saved preview. Conflicts are reported per student.",
  shape: { drive_id: uuid, ...confirmShape },
  run: (a, { drive_id, ...i }, dryRun) => confirmSchedule(a, drive_id, i, { dryRun }),
});
write({
  name: "campus_messages_preview",
  title: "Preview a stage message",
  description:
    "Makes a bulk send of the communication hub for the students of one stage. A person confirms it in the Magnet app; opt-outs and consent are applied there.",
  shape: { drive_id: uuid, ...StageMessageInput.shape },
  run: (a, { drive_id, ...i }, dryRun) => previewStageMessage(a, drive_id, i, { dryRun }),
});
write({
  name: "campus_letters_preview",
  title: "Preview status letters",
  description:
    "Makes one bulk send per published result from approved templates. A person confirms in the Magnet app.",
  shape: { drive_id: uuid, ...LettersInput.shape },
  run: (a, { drive_id, ...i }, dryRun) => previewLetters(a, drive_id, i as any, { dryRun }),
});
write({
  name: "campus_results_preview",
  title: "Propose the shortlist",
  description:
    "Proposes the shortlist from a cut-off. Nothing is published: a person publishes in the Magnet app.",
  shape: { drive_id: uuid, ...ResultRule.shape },
  run: (a, { drive_id, ...i }, dryRun) => previewResults(a, drive_id, i, { dryRun }),
});
write({
  name: "campus_offers_preview",
  title: "Preview bulk offers",
  description:
    "Shows the offers that would be drafted for shortlisted students. A person confirms in the Magnet app; each offer then goes to the approval chain.",
  shape: { drive_id: uuid, ...OfferBatchInput.shape },
  run: (a, { drive_id, ...i }, dryRun) => previewOffers(a, drive_id, i as any, { dryRun }),
});

read({
  name: "prescreens_list",
  title: "Pre-screens",
  description: "Pre-screens with status, the software's score and the review state.",
  shape: {
    job_id: uuid.optional(),
    status: z.string().max(20).optional(),
    review_status: z.string().max(20).optional(),
  },
  run: (a, x) => listPrescreens(a, x),
});
read({
  name: "prescreen_get",
  title: "One pre-screen",
  description:
    "Questions, answers, the score with criteria and evidence, model version, time, flags and the review.",
  shape: { prescreen_id: uuid },
  run: (a, x) => getPrescreen(a, x.prescreen_id),
});
write({
  name: "prescreen_start",
  title: "Start a pre-screen",
  description:
    "Invites a candidate to a WhatsApp or voice pre-screen. Consent comes first and opt-outs are applied. dry_run shows the questions and the invitation.",
  shape: StartInput.shape,
  run: (a, x, dryRun) => startPrescreen(a, x as any, { dryRun }),
});
write({
  name: "prescreen_review",
  title: "Review a pre-screen",
  description: "Accepts the result or overrides it with a reason. Moves nothing in the pipeline.",
  shape: { prescreen_id: uuid, ...ReviewInput.shape },
  run: (a, { prescreen_id, ...i }, dryRun) => reviewPrescreen(a, prescreen_id, i, { dryRun }),
});

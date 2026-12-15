import { GraduationCap, Landmark, Mic, School, ScanSearch } from "lucide-react";
import type { Feature, FeatureDetail } from "./types";
import { step } from "./util";

/** Campus and bulk hiring and the AI pre-screen (Phase 6 part C). Docs: docs/CAMPUS.md, docs/PRESCREEN.md. */
export const CAMPUS: Feature[] = [
  {
    id: "campus",
    hub: "talent",
    section: "Bring people in",
    route: "/campus",
    label: "Campus",
    verb: "Run a campus drive",
    description:
      "One page for college hiring: the college directory, drives with student registration, the test, the queue and results, and bulk tools that always show a preview first.",
    minutes: 20,
    icon: GraduationCap,
    access: "campus.view",
    status: "live",
    primary: true,
    goKey: "m",
    keywords: "campus college drive students tpo placement bulk registration results walk-in",
    related: ["drives", "assessments", "campus-prescreen", "intake"],
    journey: [
      step(
        "Add the college",
        "Open the Colleges tab and add the college with its tier and its placement officer.",
        "/campus",
        "Tier 1, 2 or 3 feeds the fairness report.",
      ),
      step(
        "Create the drive",
        "On the Drives tab pick the college and the job, then set dates and the test.",
        "/campus",
        "The linked test must already be published.",
      ),
      step(
        "Open registration",
        "Generate the drive page, publish it and share the link with the placement officer.",
        "/campus",
        "Students register on the public drive page.",
      ),
      step(
        "Test and review",
        "Send the test, close testing and review the shortlist yourself.",
        "/campus",
        "Bulk steps show a preview and need your confirm.",
      ),
      step(
        "Publish the results",
        "Publish a shortlist, then send letters or draft offers from the preview.",
        "/campus",
        "A person publishes results. Nothing is sent without that click.",
      ),
    ],
    tools: {
      rest: ["/api/v1/campus/drives", "/api/v1/campus/colleges"],
      mcp: [
        "campus_drives_list",
        "campus_drive_create",
        "campus_dashboard",
        "campus_results_preview",
      ],
      doc: "docs/CAMPUS.md",
    },
  },
  {
    id: "campus-colleges",
    hub: "talent",
    section: "Bring people in",
    route: "/campus",
    primary: false,
    where: "Campus, Colleges tab",
    label: "Colleges",
    verb: "Keep the college directory",
    description:
      "Every college you work with: tier, place, MoU status, its placement officers and coordinators and the drives held there, with registered, tested and offered counts.",
    minutes: 10,
    icon: School,
    access: "campus.view",
    status: "live",
    keywords: "college directory tpo placement officer mou tier contacts",
    related: ["campus", "fairness"],
    journey: [
      step(
        "Open the directory",
        "Go to Campus and open the Colleges tab.",
        "/campus",
        "Viewers can read but not change.",
      ),
      step(
        "Add a college",
        "Enter name, city, state, tier and MoU status.",
        "/campus",
        "Pick the tier honestly: reports group by it.",
      ),
      step(
        "Add its contacts",
        "Add the placement officer and issue a portal link they use without an account.",
        "/campus",
        "A link is shown once, so copy it then.",
      ),
    ],
    tools: {
      rest: ["/api/v1/campus/colleges"],
      mcp: [
        "campus_colleges_list",
        "campus_college_create",
        "campus_contact_add",
        "campus_tpo_link_issue",
      ],
      doc: "docs/CAMPUS.md",
    },
  },
  {
    id: "campus-prescreen",
    hub: "talent",
    section: "Screening and shortlists",
    route: "/campus",
    primary: false,
    where: "Campus, Pre-screens tab",
    label: "Pre-screens",
    verb: "Review AI pre-screens",
    description:
      "Short WhatsApp or voice conversations that ask a candidate five to eight questions. Software scores the answers with evidence and a person reviews every result.",
    minutes: 10,
    icon: ScanSearch,
    access: "campus.view",
    status: "live",
    keywords: "prescreen pre-screen whatsapp voice questions conversation review score",
    related: ["campus", "screening", "inbox"],
    journey: [
      step(
        "Open the Pre-screens tab",
        "Go to Campus, then Pre-screens.",
        "/campus",
        "You need the pre-screen right to see it.",
      ),
      step(
        "Read an answer set",
        "Open one to see the questions, answers, score, evidence and flags.",
        "/campus",
        "Knock-outs only flag. They never reject.",
      ),
      step(
        "Accept or override",
        "Accept the score or override it with a reason.",
        "/campus",
        "Review moves nothing in the pipeline.",
      ),
    ],
    tools: {
      rest: ["/api/v1/prescreens"],
      mcp: ["prescreens_list", "prescreen_get", "prescreen_start", "prescreen_review"],
      doc: "docs/PRESCREEN.md",
    },
  },
  {
    id: "campus-drive-page",
    kind: "public",
    hub: "talent",
    section: "Bring people in",
    route: "/drive/$slug",
    label: "Drive page",
    verb: "Register for a campus drive",
    description:
      "The public page of one campus drive, written from the job. A student reads it and registers with a form, no account needed.",
    icon: GraduationCap,
    access: "signed-in",
    status: "live",
    keywords: "drive registration students public page microsite",
    related: ["campus", "forms-public"],
    journey: [
      step(
        "Open the drive link",
        "The student opens the link shared by the placement office.",
        "/drive/$slug",
        "It works on any phone.",
      ),
      step(
        "Register",
        "Fill in the form and give consent.",
        "/drive/$slug",
        "A repeat registration is not added twice.",
      ),
      step(
        "Wait for the test",
        "Magnet sends the test invite by the channel the student chose.",
        "/drive/$slug",
        "Late registrants wait for approval.",
      ),
    ],
    tools: {
      rest: ["/api/campus/public"],
      mcp: ["campus_microsite_publish"],
      doc: "docs/CAMPUS.md",
    },
  },
  {
    id: "tpo-portal",
    kind: "public",
    hub: "talent",
    section: "Bring people in",
    route: "/tpo/$token",
    covers: ["/tpo"],
    label: "Placement portal",
    verb: "Follow a drive as a placement officer",
    description:
      "A read only portal for a college placement officer, opened from a magic link sent by email. It shows registrations and progress of the drives at that college.",
    icon: Landmark,
    access: "signed-in",
    status: "live",
    keywords: "tpo placement officer portal college magic link",
    related: ["campus", "campus-colleges"],
    journey: [
      step(
        "Ask for a link",
        "Enter your email on the portal page.",
        "/tpo",
        "Only addresses saved on a college get a link.",
      ),
      step(
        "Open the link",
        "Open the link from the email.",
        "/tpo/$token",
        "Links expire and can be revoked.",
      ),
      step(
        "Follow the drive",
        "See registrations, test progress and results for your students.",
        "/tpo/$token",
        "You cannot change anything here.",
      ),
    ],
    tools: { rest: ["/api/campus/tpo"], mcp: ["campus_tpo_link_issue"], doc: "docs/CAMPUS.md" },
  },
  {
    id: "prescreen-voice",
    kind: "public",
    hub: "talent",
    section: "Screening and shortlists",
    route: "/prescreen/$token",
    label: "Voice pre-screen page",
    verb: "Take a voice pre-screen",
    description:
      "The candidate's page for a voice pre-screen: it shows the consent and the recording notice with two ticks, then starts the call.",
    icon: Mic,
    access: "signed-in",
    status: "live",
    keywords: "voice prescreen consent recording call candidate",
    related: ["campus-prescreen", "screening"],
    journey: [
      step(
        "Open the link",
        "The candidate opens the link they were sent.",
        "/prescreen/$token",
        "The link is personal.",
      ),
      step(
        "Give consent",
        "Tick both boxes: the purpose and the recording notice.",
        "/prescreen/$token",
        "Without both ticks no call starts.",
      ),
      step(
        "Answer the questions",
        "Speak the answers to five to eight questions.",
        "/prescreen/$token",
        "A person reviews the result.",
      ),
    ],
    tools: { rest: ["/api/prescreen/public"], mcp: ["prescreen_start"], doc: "docs/PRESCREEN.md" },
  },
];

const dd = (
  who: string,
  tips: string[],
  mistakes: string[],
  creates: string[],
  reads: string[],
): FeatureDetail => ({ who, tips, mistakes, creates, reads });

export const CAMPUS_DETAILS: Record<string, FeatureDetail> = {
  campus: dd(
    "Magnet Admins, Recruiters and Coordinators run drives; Viewers can read. Hiring Managers, Interviewers and Agency users do not see it.",
    [
      "The page has three tabs: Drives, Colleges and Pre-screens. Start on Colleges if the college is new.",
      "Every bulk step (invites, schedule, messages, letters, results, offers) shows a preview first and needs a second confirm with the preview hash.",
      "Moving a drive to results copies finished test scores to the students and marks invited students who never opened the test.",
      "Drive stages follow the drive status: registration, test, GD, interview and results.",
    ],
    [
      "Linking a test that is not published yet. The drive needs a published test from Interviews and tests.",
      "Expecting results or offers to go out on their own. A person publishes results and confirms offers in the app.",
      "Sharing the walk-in check in link widely. It is shown once when set up and should go only to the people on site.",
    ],
    [
      "Colleges, contacts, drives, students and their decisions",
      "Bulk batches with a saved preview",
      "Interviews booked from a confirmed schedule",
    ],
    [
      "Jobs and their stages",
      "Published tests",
      "Candidates already in Magnet, to avoid duplicates",
    ],
  ),
  "campus-colleges": dd(
    "Magnet Admins, Recruiters and Coordinators manage the directory; Viewers read it. Contact details are shown only to Admin, Recruiter and Coordinator.",
    [
      "Each contact is a placement officer or coordinator; their address and phone are stored encrypted.",
      "Issue a portal link from the contact row and send it to them. You can revoke every open link of a contact at once.",
      "The college card lists past drives with registered, tested, shortlisted and offered counts.",
    ],
    [
      "Leaving the tier empty. The fairness report groups by college tier, so those students fall into no group.",
      "Pasting the portal link into a shared chat. It opens the college data to whoever holds it, so revoke it if that happens.",
    ],
    [
      "A college record",
      "Contacts with encrypted phone and address",
      "Portal links (hashed, shown once)",
    ],
    ["Past drives and their counts"],
  ),
  "campus-prescreen": dd(
    "The Pre-screens tab sits on the Campus page, so Magnet Admins, Recruiters, Coordinators and Viewers open it. Only Admins and Recruiters can start or review a pre-screen.",
    [
      "Consent comes first: a WhatsApp pre-screen asks for YES before any question, and a voice one needs two ticks.",
      "Each result shows the criteria, the evidence quoted from the answers, the model version and the time.",
      "A STOP reply ends the pre-screen at once and is recorded in the opt-out list.",
    ],
    [
      "Treating the score as a decision. It is advice, and a person accepts or overrides it with a reason.",
      "Starting a pre-screen for someone on the opt-out list. The communication hub blocks the message and the session stops.",
    ],
    ["Pre-screen sessions and answers", "A review record with the reason for any override"],
    ["The job and its rubric", "Opt-outs and consent from the communication hub"],
  ),
  "campus-drive-page": dd(
    "Students who get the drive link from their placement office. No sign in is needed; staff manage the page from Campus.",
    [
      "The page text is written from the job and the drive, then published by a staff member.",
      "Registration closes at the date set on the drive; later registrants wait for approval.",
      "Students tick consent on the form before anything is stored.",
    ],
    [
      "Sharing the link before it is published. The page shows nothing until a person publishes it.",
      "Registering twice with another email. The same person is matched and not added twice, which can confuse the student.",
    ],
    ["A student registration on the drive"],
    ["The drive and job text"],
  ),
  "tpo-portal": dd(
    "College placement officers. They sign in with an emailed magic link, not an account, and only see their own college.",
    [
      "Ask for a link on the portal page with the email saved on the college.",
      "The portal is read only: registrations, test progress and results of that college.",
      "Links can be revoked by staff at any time.",
    ],
    [
      "Asking for a link with a different email. Only addresses saved on a college receive one.",
      "Forwarding the email. The link grants access to whoever opens it until it expires.",
    ],
    ["Nothing; a link is issued by staff or on request"],
    ["The college, its drives and student counts"],
  ),
  "prescreen-voice": dd(
    "Candidates invited to a voice pre-screen. They open a personal link and need no account.",
    [
      "Both ticks are required: what the call is for and that it is recorded.",
      "The call asks five to eight questions about the job.",
      "A person reviews the result and nothing is decided on the call.",
    ],
    [
      "Opening the link on a device without a microphone. The call needs microphone access.",
      "Sharing the link. It is personal to one candidate.",
    ],
    ["A pre-screen session, answers and a recording when both ticks were given"],
    ["The job's questions"],
  ),
};

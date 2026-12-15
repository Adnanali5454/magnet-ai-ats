/** The role based "Your journey" cards on Home. Progress comes from real counts (GET /api/home), never from a stored checklist. */
import type { HomeCounts } from "./hubs";
import type { RoleKey } from "./roles";

/** Whole-workspace totals from GET /api/home (src/server/services/home.ts). */
export interface HomeProgress {
  requisitionsTotal: number;
  jobsTotal: number;
  jobsPublished: number;
  applicationsTotal: number;
  applicationsScored: number;
  interviewsTotal: number;
  scorecardsTotal: number;
  offersTotal: number;
  connectorsOn: number;
  teamSize: number;
  formsTotal: number;
}
export type HomeData = HomeCounts & { progress?: HomeProgress };

export interface RoleStep {
  title: string;
  what: string;
  to: string;
  /** feature id for the detail page */
  feature: string;
  done: (d: HomeData) => boolean;
}
export interface RoleJourney {
  role: RoleKey;
  title: string;
  intro: string;
  steps: RoleStep[];
}

const p = (d: HomeData) => d.progress;

export const ROLE_JOURNEYS: RoleJourney[] = [
  {
    role: "recruiter",
    title: "Recruiter",
    intro: "From an empty desk to a signed offer.",
    steps: [
      {
        title: "Create a job",
        what: "Open a role and write the description.",
        to: "/jobs",
        feature: "jobs",
        done: (d) => (p(d)?.jobsTotal ?? d.jobsOpen ?? 0) > 0,
      },
      {
        title: "Publish it",
        what: "Put the job on the careers site.",
        to: "/careers-site",
        feature: "careers-site",
        done: (d) => (p(d)?.jobsPublished ?? d.jobsOpen ?? 0) > 0,
      },
      {
        title: "Receive candidates",
        what: "Applications, resumes and referrals arrive.",
        to: "/candidates",
        feature: "candidates",
        done: (d) => (p(d)?.applicationsTotal ?? d.candidates ?? 0) > 0,
      },
      {
        title: "Score them",
        what: "Let Magnet read and rank, then check the evidence.",
        to: "/pipeline",
        feature: "screening",
        done: (d) => (p(d)?.applicationsScored ?? 0) > 0,
      },
      {
        title: "Interview",
        what: "Book the people you like.",
        to: "/interviews",
        feature: "interviews",
        done: (d) => (p(d)?.interviewsTotal ?? 0) > 0,
      },
      {
        title: "Make an offer",
        what: "Draft, approve and send the offer.",
        to: "/offers",
        feature: "offers",
        done: (d) => (p(d)?.offersTotal ?? 0) > 0,
      },
    ],
  },
  {
    role: "hiring_manager",
    title: "Hiring Manager",
    intro: "Approve the role, look at the shortlist, give your view.",
    steps: [
      {
        title: "Approve a requisition",
        what: "Say yes or no to a request to open a role.",
        to: "/requisitions",
        feature: "requisitions",
        done: (d) => (p(d)?.requisitionsTotal ?? 0) > 0 && (d.approvalsWaiting ?? 0) === 0,
      },
      {
        title: "Review the shortlist",
        what: "Read the people your recruiter put forward.",
        to: "/pipeline",
        feature: "pipeline",
        done: (d) => (p(d)?.applicationsTotal ?? 0) > 0,
      },
      {
        title: "Give scorecards",
        what: "Rate people you interviewed against the criteria.",
        to: "/interviews",
        feature: "scorecards",
        done: (d) => (p(d)?.scorecardsTotal ?? 0) > 0 && (d.feedbackDue ?? 0) === 0,
      },
      {
        title: "Approve the offer",
        what: "Sign off the offer for your pick.",
        to: "/offers",
        feature: "offer-approval",
        done: (d) => (p(d)?.offersTotal ?? 0) > 0,
      },
    ],
  },
  {
    role: "interviewer",
    title: "Interviewer",
    intro: "Know who you meet today, prepare, then score.",
    steps: [
      {
        title: "See today's interviews",
        what: "Your list for today, with times and links.",
        to: "/interviews",
        feature: "interviews",
        done: (d) => (p(d)?.interviewsTotal ?? 0) > 0,
      },
      {
        title: "Read the interview kit",
        what: "Questions and the resume summary for each person.",
        to: "/interviews",
        feature: "interviews",
        done: (d) => (p(d)?.interviewsTotal ?? 0) > 0,
      },
      {
        title: "Submit your scorecard",
        what: "Rate the person while it is fresh.",
        to: "/interviews",
        feature: "scorecards",
        done: (d) => (p(d)?.scorecardsTotal ?? 0) > 0 && (d.feedbackDue ?? 0) === 0,
      },
    ],
  },
  {
    role: "coordinator",
    title: "Coordinator",
    intro: "Keep interviews booked and candidates informed.",
    steps: [
      {
        title: "Check the calendar",
        what: "See who is booked and who still needs a slot.",
        to: "/interviews",
        feature: "interviews",
        done: (d) => (p(d)?.interviewsTotal ?? 0) > 0,
      },
      {
        title: "Book or reschedule",
        what: "Offer slots or move an interview.",
        to: "/interviews",
        feature: "availability",
        done: (d) => (p(d)?.interviewsTotal ?? 0) > 0,
      },
      {
        title: "Answer candidates",
        what: "Reply in the inbox and send reminders.",
        to: "/inbox",
        feature: "inbox",
        done: (d) => (d.tasksDue ?? 0) === 0,
      },
      {
        title: "Clear your tasks",
        what: "Tick off follow ups Magnet created for you.",
        to: "/tasks",
        feature: "tasks",
        done: (d) => (d.tasksDue ?? 0) === 0,
      },
    ],
  },
  {
    role: "magnet_admin",
    title: "Magnet Admin",
    intro: "Set Magnet up once, then invite the team.",
    steps: [
      {
        title: "Connect integrations",
        what: "Link HRIS, email and the other services.",
        to: "/integrations",
        feature: "integrations",
        done: (d) => (p(d)?.connectorsOn ?? 0) > 0,
      },
      {
        title: "Set sign-in",
        what: "Choose how people sign in.",
        to: "/settings/signin",
        feature: "signin",
        done: (d) => (p(d)?.teamSize ?? 0) > 1,
      },
      {
        title: "Set the AI budget",
        what: "Pick a monthly cap so costs stay known.",
        to: "/settings/ai",
        feature: "ai-settings",
        done: (d) => (p(d)?.applicationsScored ?? 0) > 0 || (p(d)?.connectorsOn ?? 0) > 0,
      },
      {
        title: "Invite your team",
        what: "Give each person a role.",
        to: "/settings",
        feature: "roles",
        done: (d) => (p(d)?.teamSize ?? 0) > 1,
      },
      {
        title: "Open the first job",
        what: "Prove it end to end with a real role.",
        to: "/jobs",
        feature: "jobs",
        done: (d) => (p(d)?.jobsTotal ?? 0) > 0,
      },
    ],
  },
  {
    role: "agency",
    title: "Agency",
    intro: "Submit good people to the roles shared with you.",
    steps: [
      {
        title: "Open a shared role",
        what: "See the roles the company shared with you.",
        to: "/jobs",
        feature: "jobs",
        done: (d) => (d.jobsOpen ?? 0) > 0,
      },
      {
        title: "Submit a candidate",
        what: "Add a person with their resume.",
        to: "/candidates",
        feature: "applications-add",
        done: (d) => (d.candidates ?? 0) > 0,
      },
      {
        title: "Follow progress",
        what: "Watch where your submissions stand.",
        to: "/pipeline",
        feature: "pipeline",
        done: (d) => (p(d)?.applicationsTotal ?? 0) > 0,
      },
    ],
  },
  {
    role: "viewer",
    title: "Viewer",
    intro: "Read the numbers and the pipeline. You cannot change anything.",
    steps: [
      {
        title: "Read the pipeline",
        what: "See where candidates are.",
        to: "/pipeline",
        feature: "pipeline",
        done: (d) => (p(d)?.applicationsTotal ?? 0) > 0,
      },
      {
        title: "Open the reports",
        what: "Time to hire, sources and funnel.",
        to: "/analytics",
        feature: "analytics",
        done: () => false,
      },
      {
        title: "Ask a question",
        what: "Type a question in plain words.",
        to: "/ask",
        feature: "ask",
        done: () => false,
      },
    ],
  },
];

export function journeysForRoles(roles: readonly string[]): RoleJourney[] {
  return ROLE_JOURNEYS.filter((j) => roles.includes(j.role));
}

export interface RoleProgress {
  done: number;
  total: number;
  /** index of the first step that is not done, or -1 */
  nextIndex: number;
}
export function roleProgress(j: RoleJourney, d: HomeData | undefined): RoleProgress {
  const flags = j.steps.map((s) => (d ? s.done(d) : false));
  const done = flags.filter(Boolean).length;
  return { done, total: j.steps.length, nextIndex: flags.indexOf(false) };
}

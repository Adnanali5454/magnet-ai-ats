/**
 * The Magnet navigation, in one place. The sidebar, the command palette, breadcrumbs and the "coming later" empty states all read this.
 * `phase` says when the page becomes real (docs/CHANGELOG.md). Pages with `phase: "now"` are real today.
 */
import {
  BarChart3,
  Briefcase,
  CalendarClock,
  ListChecks,
  Columns3,
  Globe,
  Home,
  Inbox,
  Upload,
  ClipboardList,
  ClipboardCheck,
  GraduationCap,
  FileSignature,
  UserPlus,
  Bookmark,
  Plug,
  Search,
  Settings,
  Radar,
  Share2,
  Sparkles,
  Users,
  Workflow,
  type LucideIcon,
} from "lucide-react";

export type NavKey =
  | "home"
  | "jobs"
  | "requisitions"
  | "pools"
  | "candidates"
  | "search"
  | "intake"
  | "pipeline"
  | "inbox"
  | "interviews"
  | "assessments"
  | "offers"
  | "referrals"
  | "campus"
  | "forms"
  | "capture"
  | "sources"
  | "careers"
  | "automations"
  | "analytics"
  | "ask"
  | "settings"
  | "integrations";

export interface NavItem {
  key: NavKey;
  label: string;
  to: string;
  icon: LucideIcon;
  /** "now" or the phase that builds it */
  phase:
    | "now"
    | "Phase 0 part 2"
    | "Phase 1"
    | "Phase 2"
    | "Phase 3"
    | "Phase 5"
    | "Phase 6"
    | "Phase 7";
  /** One plain sentence: what lives here */
  summary: string;
  /** What you will be able to do, for the "coming later" empty state */
  bullets: string[];
  /** Press g then this key to go there */
  goKey: string;
}

export const NAV_ITEMS: readonly NavItem[] = [
  {
    key: "home",
    label: "Home",
    to: "/",
    icon: Home,
    phase: "now",
    goKey: "h",
    summary: "What needs you today.",
    bullets: [],
  },
  {
    key: "jobs",
    label: "Jobs",
    to: "/jobs",
    icon: Briefcase,
    phase: "now",
    goKey: "j",
    summary: "Every role, from request to filled.",
    bullets: [
      "Open a requisition and get it approved",
      "Write the job post with AI help and publish it",
      "See applicants, stages and who is hiring for each job",
    ],
  },
  {
    key: "requisitions",
    label: "Requisitions",
    to: "/requisitions",
    icon: ClipboardCheck,
    phase: "now",
    goKey: "r",
    summary: "Ask to open a role and follow it through approval.",
    bullets: [],
  },
  {
    key: "candidates",
    label: "Candidates",
    to: "/candidates",
    icon: Users,
    phase: "now",
    goKey: "c",
    summary: "Everyone who ever applied, in one searchable place.",
    bullets: [
      "One profile per person, even if they apply twice",
      "Resume, timeline of every touch and notes side by side",
      "Search by skill, school, city or plain words",
    ],
  },
  {
    key: "search",
    label: "Search",
    to: "/search",
    icon: Search,
    phase: "now",
    goKey: "q",
    summary: "Find anyone you ever met, by meaning and by words.",
    bullets: [],
  },
  {
    key: "intake",
    label: "Intake",
    to: "/intake",
    icon: Upload,
    phase: "now",
    goKey: "u",
    summary: "Drop resumes or a spreadsheet and watch them being read.",
    bullets: [
      "Hundreds of files or a ZIP at once",
      "Fix what the reader was unsure about",
      "Duplicates and hidden instructions are caught for you",
    ],
  },
  {
    key: "pools",
    label: "Talent pools",
    to: "/pools",
    icon: Bookmark,
    phase: "now",
    goKey: "t",
    summary: "Keep good people close for the next role.",
    bullets: [],
  },
  {
    key: "pipeline",
    label: "Pipeline",
    to: "/pipeline",
    icon: Columns3,
    phase: "now",
    goKey: "p",
    summary: "Move candidates stage by stage, board or table.",
    bullets: [
      "Drag candidates between stages or use J, K and E",
      "Reject with a reason in one key",
      "Bulk actions for hundreds of applicants",
    ],
  },
  {
    key: "inbox",
    label: "Inbox",
    to: "/inbox",
    icon: Inbox,
    phase: "now",
    goKey: "i",
    summary: "Email, WhatsApp and SMS with candidates in one thread.",
    bullets: [
      "Reply on the channel the candidate used",
      "Templates and sequences with consent checks",
      "Nothing sends without the right permission",
    ],
  },
  {
    key: "interviews",
    label: "Interviews",
    to: "/interviews",
    icon: CalendarClock,
    phase: "Phase 3",
    goKey: "n",
    summary: "Schedule, run and review every interview.",
    bullets: [
      "Find a slot that works for everyone",
      "Meet links, recordings and transcripts attached to the candidate",
      "Scorecards from interviewers, kept separate from AI notes",
    ],
  },
  {
    key: "assessments",
    label: "Assessments",
    to: "/assessments",
    icon: ListChecks,
    phase: "now",
    goKey: "x",
    summary: "Tests and a question bank. A person always reads the results.",
    bullets: [],
  },
  {
    key: "offers",
    label: "Offers",
    to: "/offers",
    icon: FileSignature,
    phase: "now",
    goKey: "o",
    summary:
      "Build an offer, get HR approval, send it to sign and hand the new joiner to HRIS.",
    bullets: [],
  },
  {
    key: "referrals",
    label: "Referrals",
    to: "/referrals",
    icon: UserPlus,
    phase: "now",
    goKey: "l",
    summary: "Refer someone you know and follow how it is going.",
    bullets: [],
  },
  {
    key: "campus",
    label: "Campus",
    to: "/campus",
    icon: GraduationCap,
    phase: "now",
    goKey: "m",
    summary:
      "Colleges, campus drives with registration, test, queue and results, bulk tools and the AI pre-screen.",
    bullets: [],
  },
  {
    key: "forms",
    label: "Forms",
    to: "/forms",
    icon: ClipboardList,
    phase: "Phase 5",
    goKey: "f",
    summary: "Build application forms and lead forms.",
    bullets: [
      "Drag and drop questions with logic",
      "Share a link or embed it on any page",
      "Answers land straight in the candidate profile",
    ],
  },
  {
    key: "capture",
    label: "Capture",
    to: "/capture",
    icon: Radar,
    phase: "now",
    goKey: "v",
    summary: "Every way a candidate can arrive, with health, retries and a lost-lead guard.",
    bullets: [],
  },
  {
    key: "careers",
    label: "Careers site",
    to: "/careers-site",
    icon: Globe,
    phase: "now",
    goKey: "w",
    summary: "The public page where people see your jobs and apply.",
    bullets: [],
  },
  {
    key: "sources",
    label: "Sources",
    to: "/sources",
    icon: Share2,
    phase: "Phase 7",
    goKey: "s",
    summary: "Where candidates come from and what each channel costs.",
    bullets: [
      "Post a job to many places at once",
      "Tracked links and campaigns",
      "Cost per hire by source",
    ],
  },
  {
    key: "automations",
    label: "Automations",
    to: "/automations",
    icon: Workflow,
    phase: "Phase 6",
    goKey: "a",
    summary: "If this happens, do that, with a human in the loop.",
    bullets: [
      "Draw a flow: trigger, conditions, actions",
      "Test with a dry run before it goes live",
      "Every run is logged and can be undone",
    ],
  },
  {
    key: "analytics",
    label: "Analytics",
    to: "/analytics",
    icon: BarChart3,
    phase: "now",
    goKey: "y",
    summary: "Speed, quality and cost of hiring.",
    bullets: [
      "Time to hire and stage drop-off",
      "Source quality and offer acceptance",
      "Fairness checks on every stage",
    ],
  },
  {
    key: "ask",
    label: "Ask Magnet",
    to: "/ask",
    icon: Sparkles,
    phase: "now",
    goKey: "k",
    summary: "Ask questions about your hiring in plain words.",
    bullets: [
      "Who are the best five for this job, and why",
      "Summaries of interviews and long threads",
      "Answers always show their evidence",
    ],
  },
  {
    key: "integrations",
    label: "Integrations",
    to: "/integrations",
    icon: Plug,
    phase: "now",
    goKey: "g",
    summary: "Connect Magnet to HRIS, Microsoft 365, Meta and more.",
    bullets: [
      "One page to set up, test, switch on or off and monitor every connector",
      "Credentials stored encrypted",
      "Clear health status and logs for each connection",
    ],
  },
  {
    key: "settings",
    label: "Settings",
    to: "/settings",
    icon: Settings,
    phase: "now",
    goKey: "e",
    summary: "Your profile, workspace, roles and appearance.",
    bullets: [],
  },
];

export const NAV_BY_KEY = Object.fromEntries(NAV_ITEMS.map((n) => [n.key, n])) as Record<
  NavKey,
  NavItem
>;

export function navForPath(pathname: string): NavItem | undefined {
  if (pathname === "/") return NAV_BY_KEY.home;
  return NAV_ITEMS.find(
    (n) => n.to !== "/" && (pathname === n.to || pathname.startsWith(n.to + "/")),
  );
}

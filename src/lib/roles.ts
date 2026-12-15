/**
 * Magnet roles and what they may do. Shared by the server (permission checks) and the browser (what to show).
 * The server always re-checks; hiding a button is never the protection.
 */
export const ROLE_KEYS = [
  "magnet_admin",
  "recruiter",
  "hiring_manager",
  "interviewer",
  "coordinator",
  "agency",
  "viewer",
] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

export interface RoleDefinition {
  key: RoleKey;
  name: string;
  description: string;
  /** Staff see every workspace they are a member of; agency users only see the jobs shared with them. */
  external: boolean;
}

export const ROLE_DEFINITIONS: readonly RoleDefinition[] = [
  {
    key: "magnet_admin",
    name: "Magnet Admin",
    description: "Runs Magnet: users, roles, settings, integrations and everything else.",
    external: false,
  },
  {
    key: "recruiter",
    name: "Recruiter",
    description: "Owns jobs and candidates: posts, screens, moves candidates and sends messages.",
    external: false,
  },
  {
    key: "hiring_manager",
    name: "Hiring Manager",
    description: "Owns the hiring decision for their own jobs and sees only those.",
    external: false,
  },
  {
    key: "interviewer",
    name: "Interviewer",
    description: "Sees assigned interviews and gives feedback.",
    external: false,
  },
  {
    key: "coordinator",
    name: "Coordinator",
    description: "Schedules interviews and keeps candidates informed.",
    external: false,
  },
  {
    key: "agency",
    name: "Agency",
    description: "External recruiter who sees and submits to the jobs shared with them.",
    external: true,
  },
  {
    key: "viewer",
    name: "Viewer",
    description: "Read only access to what they are given.",
    external: false,
  },
] as const;

export const ROLE_NAMES: Record<RoleKey, string> = Object.fromEntries(
  ROLE_DEFINITIONS.map((r) => [r.key, r.name]),
) as Record<RoleKey, string>;

export function isRoleKey(v: unknown): v is RoleKey {
  return typeof v === "string" && (ROLE_KEYS as readonly string[]).includes(v);
}

/** Capabilities used by the shell now; later phases add their own beside these. */
export type Capability =
  | "settings.manage"
  | "integrations.view"
  | "integrations.manage"
  | "developer.manage"
  | "users.manage"
  | "jobs.manage"
  | "candidates.view"
  | "reports.view"
  | "home.view"
  | "requisitions.view"
  | "requisitions.create"
  | "requisitions.approve"
  | "jobs.view"
  | "pipeline.move"
  | "candidates.write"
  | "candidates.view_own"
  | "notes.write"
  | "pools.manage"
  | "sensitive.contact"
  | "sensitive.compensation"
  | "ai.use"
  | "ai.usage"
  | "careers.manage"
  | "screening.view"
  | "screening.manage"
  | "interviews.view"
  | "interviews.manage"
  | "scorecards.submit"
  | "interviews.analytics"
  | "assessments.view"
  | "assessments.manage"
  | "assessments.grade"
  | "transcripts.view"
  | "transcripts.manage"
  | "offers.view"
  | "offers.manage"
  | "offers.approve"
  | "offers.send"
  | "offers.handoff"
  | "offers.templates"
  | "verification.view"
  | "verification.manage"
  | "portal.message"
  | "referrals.submit"
  | "referrals.manage"
  | "checklists.manage"
  | "forms.view"
  | "forms.manage"
  | "forms.responses"
  | "capture.view"
  | "capture.manage"
  | "automations.view"
  | "automations.manage"
  | "automations.publish"
  | "automations.approve"
  | "comms.view"
  | "comms.send"
  | "comms.manage"
  | "comms.admin"
  | "campus.view"
  | "campus.manage"
  | "prescreen.view"
  | "prescreen.manage";

const CAPABILITIES: Record<Capability, readonly RoleKey[]> = {
  "settings.manage": ["magnet_admin"],
  "users.manage": ["magnet_admin"],
  // plan 8.5: everyone who sends or schedules can see whether an integration is healthy; only Magnet Admin changes anything
  "integrations.view": ["magnet_admin", "recruiter", "coordinator"],
  "integrations.manage": ["magnet_admin"],
  // Phase 5 part B: the capture dashboard, error queue and replay. Channel settings and sheet syncs need capture.manage.
  "capture.view": ["magnet_admin", "recruiter", "coordinator"],
  "capture.manage": ["magnet_admin", "recruiter"],
  // Phase 6B: workflows. Anyone who works the pipeline can see them; building is for recruiters; going live and approving are people's calls.
  "automations.view": ["magnet_admin", "recruiter", "coordinator", "hiring_manager", "viewer"],
  "automations.manage": ["magnet_admin", "recruiter"],
  "automations.publish": ["magnet_admin", "recruiter"],
  "automations.approve": ["magnet_admin", "recruiter"],
  "developer.manage": ["magnet_admin"],
  "jobs.manage": ["magnet_admin", "recruiter"],
  "candidates.view": [
    "magnet_admin",
    "recruiter",
    "hiring_manager",
    "interviewer",
    "coordinator",
    "viewer",
  ],
  "reports.view": ["magnet_admin", "recruiter", "hiring_manager", "viewer"],
  "home.view": ROLE_KEYS,
  // Phase 1 part A. Data scope (own jobs, assigned candidates, own submissions) is enforced on the server in ats/access.ts.
  "requisitions.view": ["magnet_admin", "recruiter", "hiring_manager", "viewer"],
  "requisitions.create": ["magnet_admin", "recruiter", "hiring_manager"],
  "requisitions.approve": ["magnet_admin", "hiring_manager"],
  "jobs.view": ROLE_KEYS,
  "pipeline.move": ["magnet_admin", "recruiter", "hiring_manager"],
  "candidates.view_own": ["agency"],
  "candidates.write": ["magnet_admin", "recruiter", "coordinator", "agency"],
  "notes.write": ["magnet_admin", "recruiter", "hiring_manager", "interviewer", "coordinator"],
  "pools.manage": ["magnet_admin", "recruiter"],
  "sensitive.contact": ["magnet_admin", "recruiter", "coordinator", "hiring_manager", "agency"],
  "sensitive.compensation": ["magnet_admin", "recruiter", "hiring_manager"],
  "ai.use": ["magnet_admin", "recruiter", "hiring_manager"],
  // AI cost dashboard (who spends what): Magnet Admin only
  "ai.usage": ["magnet_admin"],
  // careers site page, tracked links and source stats (Phase 1 part C)
  "careers.manage": ["magnet_admin", "recruiter"],
  // Phase 2 part A. Interviewers and Agency never see AI scores; job scope is enforced in ats/access.ts.
  "screening.view": ["magnet_admin", "recruiter", "hiring_manager", "coordinator", "viewer"],
  "screening.manage": ["magnet_admin", "recruiter", "hiring_manager"],
  // Phase 3 part A. Interviewers see only interviews they sit on; Hiring Managers only their jobs (interviews/access.ts). Agency nothing.
  "interviews.view": [
    "magnet_admin",
    "recruiter",
    "hiring_manager",
    "interviewer",
    "coordinator",
    "viewer",
  ],
  "interviews.manage": ["magnet_admin", "recruiter", "hiring_manager", "coordinator"],
  "scorecards.submit": ["magnet_admin", "recruiter", "hiring_manager", "interviewer"],
  "interviews.analytics": ["magnet_admin", "recruiter", "hiring_manager"],
  // Phase 3 part B. Results are scoped to the person's jobs and applications on the server (Interviewer: assigned only; Agency: nothing).
  "assessments.view": [
    "magnet_admin",
    "recruiter",
    "hiring_manager",
    "coordinator",
    "viewer",
    "interviewer",
  ],
  // question bank, test builder, invites
  "assessments.manage": ["magnet_admin", "recruiter", "hiring_manager"],
  "assessments.grade": ["magnet_admin", "recruiter", "hiring_manager"],
  // Phase 3 part B. Transcripts are the most sensitive text we hold: not for Coordinator, Viewer or Agency. Interviewers only on their own interviews.
  "transcripts.view": ["magnet_admin", "recruiter", "hiring_manager", "interviewer"],
  "transcripts.manage": ["magnet_admin", "recruiter", "hiring_manager"],
  // Phase 4. Offer status is visible to these roles; the pay inside an offer needs "sensitive.compensation" on top (offers/comp.ts).
  // Approving also needs the role named by the approval step; sending, approving and handing off need a signed-in person, never an API key.
  "offers.view": ["magnet_admin", "recruiter", "hiring_manager", "coordinator", "viewer"],
  "offers.manage": ["magnet_admin", "recruiter"],
  "offers.approve": ["magnet_admin", "hiring_manager", "recruiter"],
  "offers.send": ["magnet_admin", "recruiter"],
  "offers.handoff": ["magnet_admin", "recruiter"],
  "offers.templates": ["magnet_admin"],
  "verification.view": ["magnet_admin", "recruiter", "coordinator", "hiring_manager"],
  "verification.manage": ["magnet_admin", "recruiter", "coordinator"],
  "portal.message": ["magnet_admin", "recruiter", "coordinator", "hiring_manager"],
  // any signed-in employee with a Magnet role; agencies are outside the company and cannot refer
  "referrals.submit": [
    "magnet_admin",
    "recruiter",
    "hiring_manager",
    "interviewer",
    "coordinator",
    "viewer",
  ],
  "referrals.manage": ["magnet_admin", "recruiter"],
  "checklists.manage": ["magnet_admin", "recruiter"],
  // Phase 5 part A. Forms are candidate facing, so only Magnet Admin and Recruiter build them. Answers are personal data: not for Viewer, Interviewer or Agency.
  "forms.view": ["magnet_admin", "recruiter", "hiring_manager", "coordinator", "viewer"],
  "forms.manage": ["magnet_admin", "recruiter"],
  "forms.responses": ["magnet_admin", "recruiter", "hiring_manager", "coordinator"],
  // Phase 6 part A. Messages are personal data: not for Viewer, Interviewer, Hiring Manager or Agency. Sending is always a person's click.
  "comms.view": ["magnet_admin", "recruiter", "coordinator"],
  "comms.send": ["magnet_admin", "recruiter", "coordinator"],
  // templates, sequences, bulk sends and opt-outs on behalf of a person
  "comms.manage": ["magnet_admin", "recruiter"],
  // provider routing, quiet hours and rate caps
  "comms.admin": ["magnet_admin"],
  // Phase 6 part C: campus drives, colleges, TPO links, bulk actions; the AI pre-screen and its human review
  "campus.view": ["magnet_admin", "recruiter", "coordinator", "viewer"],
  "campus.manage": ["magnet_admin", "recruiter", "coordinator"],
  "prescreen.view": ["magnet_admin", "recruiter", "coordinator", "hiring_manager", "viewer"],
  "prescreen.manage": ["magnet_admin", "recruiter"],
};

export function can(roles: readonly string[], capability: Capability): boolean {
  const allowed = CAPABILITIES[capability];
  return roles.some((r) => (allowed as readonly string[]).includes(r));
}

export function roleNames(keys: readonly string[]): string[] {
  return keys.map((k) => (isRoleKey(k) ? ROLE_NAMES[k] : k));
}

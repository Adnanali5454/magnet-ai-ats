/** Browser safe constants for the ATS: pipeline templates, enums and labels. Shared by the server (validation) and the UI. */

export const PIPELINE_TEMPLATE_KEYS = [
  "tech",
  "sales",
  "ops",
  "design",
  "interns",
  "mentors",
] as const;
export type PipelineTemplateKey = (typeof PIPELINE_TEMPLATE_KEYS)[number];

export interface StageTemplate {
  name: string;
  kind: "applied" | "active" | "offer" | "hired";
  slaHours: number | null;
  requiresScorecard: boolean;
}
const st = (
  name: string,
  kind: StageTemplate["kind"] = "active",
  slaHours: number | null = null,
  requiresScorecard = false,
): StageTemplate => ({ name, kind, slaHours, requiresScorecard });

export const PIPELINE_TEMPLATES: Record<
  PipelineTemplateKey,
  { label: string; stages: StageTemplate[] }
> = {
  tech: {
    label: "Tech",
    stages: [
      st("Applied", "applied", 48),
      st("Screen", "active", 72),
      st("Technical round", "active", 96, true),
      st("Manager round", "active", 96, true),
      st("Offer", "offer", 72),
      st("Hired", "hired"),
    ],
  },
  sales: {
    label: "Sales",
    stages: [
      st("Applied", "applied", 24),
      st("Phone screen", "active", 48),
      st("Role play", "active", 72, true),
      st("Manager round", "active", 72, true),
      st("Offer", "offer", 48),
      st("Hired", "hired"),
    ],
  },
  ops: {
    label: "Ops",
    stages: [
      st("Applied", "applied", 48),
      st("Screen", "active", 72),
      st("Interview", "active", 96, true),
      st("Offer", "offer", 72),
      st("Hired", "hired"),
    ],
  },
  design: {
    label: "Design",
    stages: [
      st("Applied", "applied", 48),
      st("Portfolio review", "active", 72),
      st("Design task", "active", 168),
      st("Panel round", "active", 96, true),
      st("Offer", "offer", 72),
      st("Hired", "hired"),
    ],
  },
  interns: {
    label: "Interns",
    stages: [
      st("Applied", "applied", 72),
      st("Screen", "active", 96),
      st("Interview", "active", 96, true),
      st("Offer", "offer", 72),
      st("Joined", "hired"),
    ],
  },
  mentors: {
    label: "Mentors",
    stages: [
      st("Applied", "applied", 72),
      st("Intro call", "active", 96),
      st("Demo session", "active", 120, true),
      st("Offer", "offer", 72),
      st("Onboarded", "hired"),
    ],
  },
};

export const JOB_STATUSES = ["draft", "open", "on_hold", "closed", "archived"] as const;
export const EMPLOYMENT_TYPES = ["full_time", "intern", "contract"] as const;
export const LOCATION_TYPES = ["onsite", "hybrid", "remote"] as const;
export const URGENCIES = ["low", "normal", "high", "critical"] as const;
export const REQUISITION_REASONS = [
  "new_role",
  "replacement",
  "expansion",
  "backfill",
  "other",
] as const;
export const REQUISITION_STATUSES = [
  "draft",
  "pending_approval",
  "approved",
  "rejected",
  "cancelled",
  "closed",
] as const;
export const TEAM_ROLES = [
  "recruiter",
  "hiring_manager",
  "panel",
  "coordinator",
  "agency",
] as const;
export const APPLICATION_STATUSES = ["active", "rejected", "withdrawn", "hired"] as const;

export const DEFAULT_APPROVAL_CHAIN = [
  { key: "manager", label: "Manager", role: "hiring_manager" },
  { key: "department_head", label: "Department head", role: "hiring_manager" },
  { key: "hr", label: "HR", role: "magnet_admin" },
] as const;

export const DEFAULT_REJECT_REASONS = [
  ["skills_gap", "Skills do not match the role"],
  ["experience", "Not enough relevant experience"],
  ["overqualified", "Overqualified"],
  ["salary", "Salary expectation too high"],
  ["notice_period", "Notice period too long"],
  ["location", "Location does not work"],
  ["culture", "Not the right fit for the team"],
  ["failed_assessment", "Did not pass the assessment"],
  ["failed_interview", "Did not pass the interview"],
  ["position_filled", "Position filled"],
  ["duplicate", "Duplicate application"],
  ["other", "Other"],
] as const;
export const DEFAULT_WITHDRAW_REASONS = [
  ["accepted_other", "Accepted another offer"],
  ["salary", "Salary does not meet expectation"],
  ["not_interested", "No longer interested"],
  ["role_mismatch", "Role is not what they expected"],
  ["relocation", "Cannot relocate"],
  ["no_response", "Stopped responding"],
  ["other", "Other"],
] as const;

export const DEFAULT_SOURCES = [
  ["careers_site", "Careers site", "careers_site"],
  ["referral", "Employee referral", "referral"],
  ["linkedin", "LinkedIn", "social"],
  ["job_board", "Job boards", "job_board"],
  ["agency", "Agency", "agency"],
  ["campus", "Campus", "campus"],
  ["import", "Import", "import"],
  ["manual", "Added by hand", "manual"],
  ["rediscovery", "Rediscovery", "other"],
] as const;

export const labelOf = (v: string) => v.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** Template messages for reject and withdraw. Phase 1 only stores the stub on the rejection; sending arrives with the communication hub. */
export const MESSAGE_TEMPLATES = [
  { key: "none", label: "Do not send a message", subject: "", body: "" },
  {
    key: "polite_no",
    label: "Polite no, keep in touch",
    subject: "Your application for {{job}}",
    body: "Hi {{first_name}}, thank you for your time. We have decided not to move ahead for the {{job}} role right now. We will keep your profile and may reach out for future roles. the company hiring team",
  },
  {
    key: "after_interview",
    label: "After interviews, with thanks",
    subject: "Update on {{job}}",
    body: "Hi {{first_name}}, thank you for the time you gave our team. After careful thought we will not be taking your application forward for {{job}}. We enjoyed meeting you. the company hiring team",
  },
  {
    key: "position_filled",
    label: "Position filled",
    subject: "{{job}} has been filled",
    body: "Hi {{first_name}}, the {{job}} role has been filled. Thank you for applying. We would love to stay in touch. the company hiring team",
  },
] as const;

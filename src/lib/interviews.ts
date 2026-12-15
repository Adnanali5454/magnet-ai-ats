/** Shared (server and browser) constants for interviews and scorecards. */

export const INTERVIEW_TYPES = [
  "phone_screen",
  "video",
  "onsite",
  "assignment",
  "case_study",
  "group_discussion",
  "walk_in",
] as const;
export type InterviewType = (typeof INTERVIEW_TYPES)[number];
export const TYPE_LABELS: Record<InterviewType, string> = {
  phone_screen: "Phone screen",
  video: "Video interview",
  onsite: "On site",
  assignment: "Assignment",
  case_study: "Case study",
  group_discussion: "Group discussion",
  walk_in: "Walk in",
};
/** Types that need a meeting link from a provider by default. */
export const ONLINE_TYPES: readonly InterviewType[] = ["video", "phone_screen", "group_discussion"];

export const INTERVIEW_STATUSES = [
  "requested",
  "scheduled",
  "completed",
  "cancelled",
  "no_show",
] as const;
export type InterviewStatus = (typeof INTERVIEW_STATUSES)[number];
export const STATUS_LABELS: Record<InterviewStatus, string> = {
  requested: "Waiting for the candidate",
  scheduled: "Scheduled",
  completed: "Done",
  cancelled: "Cancelled",
  no_show: "No show",
};

export const PROVIDERS = ["manual", "microsoft_teams", "google_meet", "lms"] as const;
export type MeetingProvider = (typeof PROVIDERS)[number];
export const PROVIDER_NAMES: Record<MeetingProvider, string> = {
  manual: "Your own link",
  microsoft_teams: "Microsoft Teams",
  google_meet: "Google Meet",
  lms: "LMS live room",
};

export const RECOMMENDATIONS = ["strong_yes", "yes", "no", "strong_no"] as const;
export type Recommendation = (typeof RECOMMENDATIONS)[number];
export const RECOMMENDATION_LABELS: Record<Recommendation, string> = {
  strong_yes: "Strong yes",
  yes: "Yes",
  no: "No",
  strong_no: "Strong no",
};
export const RECOMMENDATION_SCORE: Record<Recommendation, number> = {
  strong_yes: 2,
  yes: 1,
  no: -1,
  strong_no: -2,
};

export const PARTICIPANT_ROLES = ["lead", "panelist", "shadow", "observer"] as const;

/** Consent to record an interview. Bump `version` when the words change; consents store the version the person saw. */
export const RECORDING_CONSENT = {
  purpose: "recording",
  version: "interview-recording-2026-10-v1",
  label: "It is fine to record this interview and make a written transcript.",
  body: "the company would like to record this interview (video and audio) and make a written transcript, so the hiring team can review it fairly. Only the hiring team can see it. You can say no and still be interviewed: nothing is recorded unless you agree. We keep it with your application for up to 5 years, then it is anonymised; we write to you before that. Ask HR any time to see or delete it.",
} as const;

export const REMINDER_HOURS = [24, 1] as const;

export const MIN_NOTICE_MINUTES = 120;
export const PUBLIC_SLOT_DAYS = 14;

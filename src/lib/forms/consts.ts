/** Zero-dependency constants for Magnet Forms (no zod), so the public page ships as little code as possible. */
export const QUESTION_TYPES = [
  "short_text",
  "long_text",
  "email",
  "phone",
  "number",
  "website",
  "date",
  "multiple_choice",
  "picture_choice",
  "dropdown",
  "yes_no",
  "legal",
  "opinion_scale",
  "rating",
  "nps",
  "ranking",
  "matrix",
  "file_upload",
  "video_answer",
  "audio_answer",
  "statement",
  "group",
  "contact",
  "address",
  "booking",
  "signature",
  "linkedin_import",
] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

/** Types that show something but collect no answer. */
export const DISPLAY_ONLY: readonly QuestionType[] = ["statement"];
export const FILE_TYPES: readonly QuestionType[] = [
  "file_upload",
  "video_answer",
  "audio_answer",
  "signature",
];
/** Question types that hold free text a model may summarise (always as untrusted data). */
export const OPEN_TEXT_TYPES: readonly QuestionType[] = ["short_text", "long_text"];

export const QUESTION_LABELS: Record<QuestionType, string> = {
  short_text: "Short text",
  long_text: "Long text",
  email: "Email",
  phone: "Phone with country code",
  number: "Number",
  website: "Website",
  date: "Date",
  multiple_choice: "Multiple choice",
  picture_choice: "Picture choice",
  dropdown: "Dropdown",
  yes_no: "Yes or no",
  legal: "Legal consent",
  opinion_scale: "Opinion scale",
  rating: "Rating",
  nps: "Net promoter score",
  ranking: "Ranking",
  matrix: "Matrix",
  file_upload: "File upload",
  video_answer: "Video answer",
  audio_answer: "Audio answer",
  statement: "Statement",
  group: "Question group",
  contact: "Contact details",
  address: "Address",
  booking: "Book a time",
  signature: "Signature",
  linkedin_import: "LinkedIn profile import",
};

export const OPS = [
  "equals",
  "not_equals",
  "contains",
  "not_contains",
  "starts_with",
  "gt",
  "gte",
  "lt",
  "lte",
  "between",
  "in",
  "is_empty",
  "not_empty",
] as const;
export type Op = (typeof OPS)[number];

/** Which candidate field an answer fills. Used by the wiring step only; never trusted blindly. */
export const MAPS_TO = [
  "full_name",
  "email",
  "phone",
  "city",
  "linkedin",
  "current_company",
  "current_title",
  "experience_years",
  "notice_period_days",
  "current_ctc",
  "expected_ctc",
  "cover_note",
  "resume",
] as const;
export type MapsTo = (typeof MAPS_TO)[number];

export const THEME_PRESETS = ["magnet", "midnight", "paper", "sunrise", "forest"] as const;
export const FONT_STACKS = {
  system: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  rounded: '"Trebuchet MS", "Segoe UI", system-ui, sans-serif',
  mono: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
} as const;
export type FontKey = keyof typeof FONT_STACKS;

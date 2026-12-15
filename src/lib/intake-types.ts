/** Shapes returned by the intake endpoints (src/server/intake). Kept by hand so the browser never imports server code. */
export interface IntakeCounts {
  total: number;
  in_progress: number;
  parsed: number;
  needs_review: number;
  duplicate: number;
  failed: number;
}
export interface IntakeBatch {
  id: string;
  name: string;
  kind: string;
  status: string;
  job_id: string | null;
  job_title: string | null;
  pool_id: string | null;
  pool_name: string | null;
  dry_run: boolean;
  counts: IntakeCounts;
  done: boolean;
  created_at: string;
}
export interface IntakeItem {
  id: string;
  batch_id: string;
  seq: number;
  kind: string;
  filename: string;
  mime: string | null;
  size_bytes: number | null;
  status: string;
  reason: string | null;
  attempts: number;
  candidate_id: string | null;
  application_id: string | null;
  duplicate_of_id: string | null;
  name: string | null;
  quality: number | null;
  security_flags: number;
  parser: string | null;
  updated_at: string;
}
export interface ReviewField {
  field: string;
  label: string;
  confidence: number;
  critical: boolean;
}
export interface Profile {
  fullName: string | null;
  email: string | null;
  phone: string | null;
  emails: string[];
  phones: string[];
  headline: string | null;
  location: string | null;
  links: { label: string; url: string }[];
  totalExperienceMonths: number | null;
  skills: string[];
  education: {
    institution: string;
    degree: string | null;
    field: string | null;
    year: number | null;
  }[];
  experience: {
    company: string;
    title: string | null;
    start: string | null;
    end: string | null;
    months: number | null;
    current: boolean;
  }[];
  certifications: string[];
  languages: string[];
  noticePeriodDays: number | null;
  currentCtc: number | null;
  expectedCtc: number | null;
  confidence: number;
  fieldConfidence: Record<string, number>;
}
export interface Flag {
  id: string;
  candidate_id: string | null;
  item_id: string | null;
  kind: string;
  channel: string;
  severity: "high" | "medium" | "low";
  pattern_id: string | null;
  excerpt: string;
  page: number | null;
  detector: string;
  status: "open" | "dismissed" | "confirmed";
  decided_at: string | null;
  note: string | null;
  created_at: string;
  candidate_name?: string | null;
}
export interface ReviewItem extends IntakeItem {
  profile: Profile;
  review_fields: ReviewField[];
  parse_info: Record<string, unknown> | null;
  flags: Flag[];
  text: string | null;
  file_url: string | null;
}
export interface DupSide {
  id: string;
  full_name: string;
  headline: string | null;
  current_company: string | null;
  current_title: string | null;
  city: string | null;
  total_experience_months: number | null;
  skills: string[];
  applications: number;
  files: number;
  source: string | null;
  created_at: string;
  status: string;
}
export interface Duplicate {
  id: string;
  status: string;
  matched_on: string[];
  confidence: number;
  newer: DupSide;
  existing: DupSide;
  created_at: string;
}
export interface MergeRow {
  id: string;
  survivor_id: string;
  merged_id: string;
  merged_at: string;
  undo_until: string;
  undone_at: string | null;
  can_undo: boolean;
}
export interface Quality {
  window_days: number | null;
  items: number;
  read_ok: number;
  average_quality: number | null;
  needs_review: number;
  failed: number;
  duplicates: number;
  ocr_share: number;
  average_parse_ms: number | null;
  manipulation_flags: number;
  by_status: Record<string, number>;
  by_parser: Record<string, { n: number; avg_quality: number | null }>;
  extraction_method: Record<string, number>;
  fields_most_often_unsure: { label: string; count: number }[];
  top_failure_reasons: { label: string; count: number }[];
}
export interface ImportPreview {
  headers: string[];
  mapping: Record<string, string>;
  total_rows: number;
  sample: { row: number; errors: string[]; data: Record<string, string> }[];
  row_errors: { row: number; errors: string[]; data: Record<string, string> }[];
  would_create: number;
  would_attach: number;
  repeated_in_file: number;
  missing_required: string[];
}

/** Letter text from a template and the offer fields. Plain text; the browser shows it with line breaks. Values are never executed. */
import { DEFAULT_LETTER, MERGE_FIELDS, type Compensation } from "@/lib/offers";

export interface LetterVars {
  candidate_name: string;
  designation: string;
  department: string;
  grade: string;
  location: string;
  company: string;
  joining_date: string;
  probation_months: string;
  valid_until: string;
  reports_to: string;
  comp: Compensation | null;
}

const inr = (n: number, cur: string) =>
  `${cur} ${n.toLocaleString(cur === "INR" ? "en-IN" : "en-US", { maximumFractionDigits: 2 })}`;

export function componentsTable(c: Compensation | null): string {
  if (!c) return "";
  const rows = c.components.map((x) => `  - ${x.name}: ${inr(x.annual, c.currency)} per year`);
  if (c.joining_bonus)
    rows.push(`  - Joining bonus (one time): ${inr(c.joining_bonus, c.currency)}`);
  return rows.join("\n");
}

/** Replaces {{field}}. Unknown fields stay visible so a template typo is noticed in the preview. Returns the text and the fields left empty. */
export function renderLetter(template: string | null | undefined, v: LetterVars) {
  const body = template?.trim() ? template : DEFAULT_LETTER;
  const values: Record<(typeof MERGE_FIELDS)[number], string> = {
    candidate_name: v.candidate_name,
    designation: v.designation,
    department: v.department,
    grade: v.grade,
    location: v.location,
    company: v.company,
    currency: v.comp?.currency ?? "",
    annual_ctc: v.comp
      ? v.comp.annual_ctc.toLocaleString(v.comp.currency === "INR" ? "en-IN" : "en-US")
      : "",
    components_table: componentsTable(v.comp),
    joining_date: v.joining_date,
    probation_months: v.probation_months,
    valid_until: v.valid_until,
    reports_to: v.reports_to,
  };
  const missing = new Set<string>();
  const text = body.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (m, name: string) => {
    if (!(name in values)) return m;
    const val = values[name as keyof typeof values];
    if (!val) missing.add(name);
    return val;
  });
  return { text, missing: [...missing] };
}

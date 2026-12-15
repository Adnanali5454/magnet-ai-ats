/* eslint-disable @typescript-eslint/no-unused-expressions */
/** The extracted profile (the AI gateway's ParsedResume) plus the rules that make it safe to store: E.164 phones, canonical skills, review list. */
import { normaliseSkills } from "../../lib/skills-taxonomy";
import type { ParsedResume } from "../ai/prompts";
import { toE164 } from "../ai/rule-extract";

export type IntakeProfile = ParsedResume;
export type FieldKey = keyof ParsedResume["fieldConfidence"];

/** Fields below this confidence go to the review screen. */
export const REVIEW_THRESHOLD = 0.7;
/** Fields that must be right before a candidate record is trusted. */
export const CRITICAL: FieldKey[] = ["fullName", "email", "phone"];

export const FIELD_LABELS: Record<FieldKey, string> = {
  fullName: "Name",
  email: "Email",
  phone: "Phone",
  location: "Location",
  links: "Links",
  education: "Education",
  experience: "Experience",
  skills: "Skills",
  certifications: "Certifications",
  languages: "Languages",
  noticePeriod: "Notice period",
  ctc: "Pay",
  totalExperience: "Total experience",
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Clean and bound a profile from any source (model, rules, spreadsheet row, human edit). */
export function normaliseProfile(p: ParsedResume): ParsedResume {
  const emails = [
    ...new Set(
      [p.email, ...p.emails]
        .filter((e): e is string => !!e)
        .map((e) => e.trim().toLowerCase())
        .filter((e) => EMAIL.test(e)),
    ),
  ].slice(0, 5);
  const phones = [
    ...new Set(
      [p.phone, ...p.phones]
        .filter((x): x is string => !!x)
        .map((x) => (x.startsWith("+") && /^\+[1-9]\d{7,14}$/.test(x) ? x : toE164(x)))
        .filter((x): x is string => !!x),
    ),
  ].slice(0, 5);
  const seen = new Set<string>();
  const links = p.links
    .map((l) => ({
      label: (l.label || "link").toLowerCase().slice(0, 30),
      url: l.url.trim().slice(0, 300),
    }))
    .filter((l) => /^https?:\/\//i.test(l.url) || /^[\w-]+(\.[\w-]+)+\//.test(l.url))
    .map((l) => ({ ...l, url: /^https?:\/\//i.test(l.url) ? l.url : `https://${l.url}` }))
    .filter((l) => (seen.has(l.url.toLowerCase()) ? false : (seen.add(l.url.toLowerCase()), true)))
    .slice(0, 10);
  const total =
    p.totalExperienceMonths != null &&
    p.totalExperienceMonths >= 0 &&
    p.totalExperienceMonths <= 900
      ? Math.round(p.totalExperienceMonths)
      : null;
  return {
    ...p,
    fullName: p.fullName ? p.fullName.replace(/\s+/g, " ").trim().slice(0, 160) || null : null,
    email: emails[0] ?? null,
    phone: phones[0] ?? null,
    emails,
    phones,
    links,
    skills: normaliseSkills(p.skills),
    totalExperienceMonths: total,
    experience: p.experience.slice(0, 30),
    education: p.education.slice(0, 10),
    certifications: p.certifications
      .map((c) => c.trim())
      .filter(Boolean)
      .slice(0, 20),
    languages: [...new Set(p.languages.map((l) => l.trim()).filter(Boolean))].slice(0, 12),
    noticePeriodDays:
      p.noticePeriodDays != null && p.noticePeriodDays >= 0 && p.noticePeriodDays <= 365
        ? Math.round(p.noticePeriodDays)
        : null,
    currentCtc: p.currentCtc != null && p.currentCtc > 0 ? Math.round(p.currentCtc) : null,
    expectedCtc: p.expectedCtc != null && p.expectedCtc > 0 ? Math.round(p.expectedCtc) : null,
  };
}

export interface ReviewField {
  field: FieldKey;
  label: string;
  confidence: number;
  critical: boolean;
}

/** Which fields a person should look at, lowest confidence first. A missing critical field is always listed. */
export function reviewFields(p: ParsedResume): ReviewField[] {
  const out: ReviewField[] = [];
  for (const k of Object.keys(p.fieldConfidence) as FieldKey[]) {
    let c = p.fieldConfidence[k];
    const empty =
      (k === "fullName" && !p.fullName) ||
      (k === "email" && !p.email) ||
      (k === "phone" && !p.phone);
    if (empty) c = 0;
    const critical = CRITICAL.includes(k);
    // optional fields that are simply absent are not worth a review
    const absentOptional = !critical && c <= 0.5 && isEmptyField(p, k);
    if (c < REVIEW_THRESHOLD && !absentOptional)
      out.push({ field: k, label: FIELD_LABELS[k], confidence: c, critical });
  }
  return out.sort((a, b) => Number(b.critical) - Number(a.critical) || a.confidence - b.confidence);
}

function isEmptyField(p: ParsedResume, k: FieldKey): boolean {
  switch (k) {
    case "location":
      return !p.location;
    case "links":
      return !p.links.length;
    case "education":
      return !p.education.length;
    case "experience":
      return !p.experience.length;
    case "skills":
      return !p.skills.length;
    case "certifications":
      return !p.certifications.length;
    case "languages":
      return !p.languages.length;
    case "noticePeriod":
      return p.noticePeriodDays == null;
    case "ctc":
      return p.currentCtc == null && p.expectedCtc == null;
    case "totalExperience":
      return p.totalExperienceMonths == null;
    default:
      return false;
  }
}

/** Latest role from the experience list (current role first, else the most recent end date). */
export function latestRole(p: ParsedResume): { company: string | null; title: string | null } {
  const cur =
    p.experience.find((e) => e.current) ??
    [...p.experience].sort((a, b) => (b.end ?? "9999-12").localeCompare(a.end ?? "9999-12"))[0];
  return { company: cur?.company ?? null, title: cur?.title ?? null };
}

export const emptyProfile = (): ParsedResume => ({
  fullName: null,
  email: null,
  phone: null,
  emails: [],
  phones: [],
  headline: null,
  location: null,
  links: [],
  totalExperienceMonths: null,
  skills: [],
  education: [],
  experience: [],
  certifications: [],
  languages: [],
  noticePeriodDays: null,
  currentCtc: null,
  expectedCtc: null,
  confidence: 0,
  fieldConfidence: {
    fullName: 0,
    email: 0,
    phone: 0,
    location: 0,
    links: 0,
    education: 0,
    experience: 0,
    skills: 0,
    certifications: 0,
    languages: 0,
    noticePeriod: 0,
    ctc: 0,
    totalExperience: 0,
  },
});

/** Fields a person typed into a form beat what was read from the file: they get full confidence. */
export function applyFormFields(p: ParsedResume, row: Record<string, unknown>): ParsedResume {
  const s = (k: string) =>
    typeof row[k] === "string"
      ? (row[k] as string).trim()
      : row[k] != null && typeof row[k] !== "object"
        ? String(row[k]).trim()
        : "";
  const out: ParsedResume = { ...p, fieldConfidence: { ...p.fieldConfidence } };
  if (s("fullName")) ((out.fullName = s("fullName")), (out.fieldConfidence.fullName = 1));
  if (s("email"))
    ((out.email = s("email").toLowerCase()),
      (out.emails = [out.email, ...out.emails]),
      (out.fieldConfidence.email = 1));
  if (s("phone")) {
    const e = toE164(s("phone"));
    if (e) ((out.phone = e), (out.phones = [e, ...out.phones]), (out.fieldConfidence.phone = 1));
  }
  if (s("city")) ((out.location = s("city")), (out.fieldConfidence.location = 1));
  const yrs = Number(s("experienceYears"));
  if (s("experienceYears") && Number.isFinite(yrs))
    ((out.totalExperienceMonths = Math.round(yrs * 12)), (out.fieldConfidence.totalExperience = 1));
  const notice = Number(s("noticePeriodDays"));
  if (s("noticePeriodDays") && Number.isFinite(notice))
    ((out.noticePeriodDays = notice), (out.fieldConfidence.noticePeriod = 1));
  const rupees = (k: string) => {
    const n = Number(s(k).replace(/,/g, ""));
    return Number.isFinite(n) && n > 0 ? (n < 1000 ? n * 100000 : n) : null;
  };
  if (rupees("currentCtc"))
    ((out.currentCtc = rupees("currentCtc")), (out.fieldConfidence.ctc = 1));
  if (rupees("expectedCtc"))
    ((out.expectedCtc = rupees("expectedCtc")), (out.fieldConfidence.ctc = 1));
  if (s("currentCompany"))
    out.experience = [
      {
        company: s("currentCompany"),
        title: s("currentTitle") || null,
        start: null,
        end: null,
        months: null,
        current: true,
      },
      ...out.experience.filter((e) => !e.current),
    ];
  const link = s("linkedin");
  if (link)
    out.links = [
      { label: "linkedin", url: /^https?:/i.test(link) ? link : `https://${link}` },
      ...out.links,
    ];
  return normaliseProfile(out);
}

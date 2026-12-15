/**
 * Public view of jobs. Everything the careers site, the feeds and the structured data show comes through `toPublicJob`, which lists the
 * allowed fields explicitly: internal data (hiring team, rubric, knock-out answers, hidden salary, requisition, budget) can never leak
 * because it is never copied.
 */
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { jobs } from "../db/schema";
import { codeFromSlug, jobSlug, mdToHtml, mdToText } from "@/lib/careers";
import { type SiteConfig } from "./site";

type Row = typeof jobs.$inferSelect;

export interface PublicQuestion {
  id: string;
  question: string;
  type: "text" | "yes_no" | "choice";
  options: string[];
  required: boolean;
}
export interface PublicJob {
  id: string;
  code: string;
  slug: string;
  title: string;
  team: string | null;
  locationType: "onsite" | "hybrid" | "remote";
  locations: string[];
  employmentType: "full_time" | "intern" | "contract";
  expMinYears: number | null;
  expMaxYears: number | null;
  salary: { min: number | null; max: number | null; currency: string } | null;
  skills: string[];
  descriptionMd: string;
  postedAt: string;
  validThrough: string;
  questions: PublicQuestion[];
}

const num = (v: string | null) => (v == null ? null : Number(v));
const DAY = 86_400_000;

export function validThroughOf(j: Pick<Row, "validThrough" | "openedAt" | "createdAt">): Date {
  if (j.validThrough) return j.validThrough;
  return new Date((j.openedAt ?? j.createdAt).getTime() + 60 * DAY);
}

/** The salary is public only when the recruiter switched "show salary" on AND a number exists. */
export function toPublicJob(j: Row): PublicJob {
  const showSalary = j.salaryVisible && (j.salaryMin != null || j.salaryMax != null);
  const qs = Array.isArray(j.screeningQuestions)
    ? (j.screeningQuestions as Record<string, unknown>[])
    : [];
  return {
    id: j.id,
    code: j.code,
    slug: jobSlug(j),
    title: j.title,
    team: j.team,
    locationType: j.locationType as PublicJob["locationType"],
    locations: (Array.isArray(j.locations) ? (j.locations as unknown[]) : [])
      .filter((x): x is string => typeof x === "string")
      .slice(0, 20),
    employmentType: j.employmentType as PublicJob["employmentType"],
    expMinYears: num(j.expMinYears),
    expMaxYears: num(j.expMaxYears),
    salary: showSalary
      ? { min: num(j.salaryMin), max: num(j.salaryMax), currency: j.salaryCurrency }
      : null,
    skills: (Array.isArray(j.skillsMust) ? (j.skillsMust as unknown[]) : [])
      .filter((x): x is string => typeof x === "string")
      .slice(0, 30),
    descriptionMd: j.description,
    postedAt: (j.openedAt ?? j.createdAt).toISOString(),
    validThrough: validThroughOf(j).toISOString(),
    // never `knockoutExpected`: the candidate must not see which answer passes
    questions: qs.slice(0, 20).map((q, n) => ({
      id: String(q.id ?? `q${n + 1}`).slice(0, 40),
      question: String(q.question ?? "").slice(0, 300),
      type: (["text", "yes_no", "choice"].includes(String(q.type))
        ? q.type
        : "text") as PublicQuestion["type"],
      options: Array.isArray(q.options)
        ? (q.options as unknown[]).map((o) => String(o).slice(0, 100)).slice(0, 12)
        : [],
      required: q.required === true,
    })),
  };
}

/** A job is on the public site when it is open, approved, not a template and not hidden. */
export const publicWhere = (workspaceId: string) =>
  and(
    eq(jobs.workspaceId, workspaceId),
    eq(jobs.status, "open"),
    eq(jobs.descriptionStatus, "approved"),
    eq(jobs.isTemplate, false),
    eq(jobs.careersVisible, true),
    sql`(${jobs.validThrough} is null or ${jobs.validThrough} > now())`,
  );

export interface JobFilters {
  q?: string;
  location?: string;
  type?: string;
  team?: string;
  /** years of experience the person has; keeps jobs whose range contains it */
  exp?: number;
  workMode?: string;
}

export async function listPublicJobs(db: Db, workspaceId: string, f: JobFilters = {}) {
  const rows = await db
    .select()
    .from(jobs)
    .where(publicWhere(workspaceId))
    .orderBy(desc(jobs.openedAt), asc(jobs.code))
    .limit(500);
  const all = rows.map(toPublicJob);
  const q = (f.q ?? "").trim().toLowerCase().slice(0, 100);
  const out = all.filter((j) => {
    if (q) {
      const hay = [j.title, j.team ?? "", j.locations.join(" "), j.skills.join(" ")]
        .join(" ")
        .toLowerCase();
      if (!q.split(/\s+/).every((w) => hay.includes(w))) return false;
    }
    if (f.location && !j.locations.some((l) => l.toLowerCase() === f.location!.toLowerCase()))
      return false;
    if (f.type && j.employmentType !== f.type) return false;
    if (f.workMode && j.locationType !== f.workMode) return false;
    if (f.team && (j.team ?? "").toLowerCase() !== f.team.toLowerCase()) return false;
    if (f.exp != null && Number.isFinite(f.exp)) {
      if (j.expMinYears != null && f.exp < j.expMinYears) return false;
      if (j.expMaxYears != null && f.exp > j.expMaxYears) return false;
    }
    return true;
  });
  const uniq = (xs: string[]) =>
    [...new Set(xs.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return {
    jobs: out,
    total: all.length,
    facets: {
      locations: uniq(all.flatMap((j) => j.locations)),
      teams: uniq(all.map((j) => j.team ?? "")),
      types: uniq(all.map((j) => j.employmentType)),
      workModes: uniq(all.map((j) => j.locationType)),
    },
  };
}

export type JobLookup =
  { state: "open"; job: PublicJob; row: Row } | { state: "gone" } | { state: "missing" };

/** open -> the job; once published but closed, held, archived or expired -> gone (410); never published or unknown -> missing (404). */
export async function lookupPublicJob(
  db: Db,
  workspaceId: string,
  slugOrCode: string,
): Promise<JobLookup> {
  const code = codeFromSlug(slugOrCode);
  if (!code) return { state: "missing" };
  const [row] = await db
    .select()
    .from(jobs)
    .where(and(eq(jobs.workspaceId, workspaceId), eq(jobs.code, code), eq(jobs.isTemplate, false)));
  if (!row) return { state: "missing" };
  const live =
    row.status === "open" &&
    row.descriptionStatus === "approved" &&
    row.careersVisible &&
    validThroughOf(row).getTime() > Date.now();
  if (live) return { state: "open", job: toPublicJob(row), row };
  // a job that was never opened (draft) must not reveal that it exists
  if (!row.openedAt || !row.careersVisible) return { state: "missing" };
  return { state: "gone" };
}

// ---- JobPosting structured data -------------------------------------------------------------------------------------------------

const EMPLOYMENT: Record<string, string> = {
  full_time: "FULL_TIME",
  intern: "INTERN",
  contract: "CONTRACTOR",
};

function place(loc: string) {
  const [city, region, country] = loc
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  return {
    "@type": "Place",
    address: {
      "@type": "PostalAddress",
      addressLocality: city ?? loc,
      ...(region ? { addressRegion: region } : {}),
      addressCountry: country ?? "IN",
    },
  };
}

export function jobPostingJsonLd(j: PublicJob, site: SiteConfig) {
  const url = `${site.baseUrl}/careers/jobs/${j.slug}`;
  const remote = j.locationType === "remote";
  const ld: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "JobPosting",
    title: j.title,
    description: mdToHtml(j.descriptionMd) || `<p>${j.title}</p>`,
    identifier: { "@type": "PropertyValue", name: site.companyName, value: j.code },
    datePosted: j.postedAt.slice(0, 10),
    validThrough: j.validThrough,
    employmentType: EMPLOYMENT[j.employmentType] ?? "FULL_TIME",
    hiringOrganization: {
      "@type": "Organization",
      name: site.companyName,
      sameAs: site.companyUrl,
      ...(site.logoUrl ? { logo: site.logoUrl } : {}),
    },
    directApply: true,
    url,
  };
  if (remote) {
    ld.jobLocationType = "TELECOMMUTE";
    ld.applicantLocationRequirements = { "@type": "Country", name: "IN" };
  } else {
    ld.jobLocation = (j.locations.length ? j.locations : [site.companyName]).map(place);
  }
  if (j.salary && (j.salary.min != null || j.salary.max != null)) {
    ld.baseSalary = {
      "@type": "MonetaryAmount",
      currency: j.salary.currency,
      value: {
        "@type": "QuantitativeValue",
        ...(j.salary.min != null ? { minValue: j.salary.min } : {}),
        ...(j.salary.max != null ? { maxValue: j.salary.max } : {}),
        unitText: "YEAR",
      },
    };
  }
  if (j.skills.length) ld.skills = j.skills.join(", ");
  if (j.expMinYears != null)
    ld.experienceRequirements = {
      "@type": "OccupationalExperienceRequirements",
      monthsOfExperience: Math.round(j.expMinYears * 12),
    };
  return ld;
}

/** Checks the fields Google asks for. Returns a list of problems (empty when the posting is valid). */
export function validateJobPosting(ld: Record<string, unknown>): string[] {
  const bad: string[] = [];
  const s = (k: string) => typeof ld[k] === "string" && (ld[k] as string).trim().length > 0;
  if (ld["@type"] !== "JobPosting") bad.push("@type must be JobPosting");
  for (const k of ["title", "description", "datePosted", "validThrough", "employmentType"])
    if (!s(k)) bad.push(`${k} is missing`);
  if (s("datePosted") && !/^\d{4}-\d{2}-\d{2}/.test(ld.datePosted as string))
    bad.push("datePosted is not an ISO date");
  if (s("validThrough") && Number.isNaN(Date.parse(ld.validThrough as string)))
    bad.push("validThrough is not a date");
  if (
    s("validThrough") &&
    s("datePosted") &&
    Date.parse(ld.validThrough as string) < Date.parse(ld.datePosted as string)
  )
    bad.push("validThrough is before datePosted");
  if (
    s("employmentType") &&
    ![
      "FULL_TIME",
      "PART_TIME",
      "CONTRACTOR",
      "TEMPORARY",
      "INTERN",
      "VOLUNTEER",
      "PER_DIEM",
      "OTHER",
    ].includes(ld.employmentType as string)
  )
    bad.push("employmentType is not a Google value");
  const org = ld.hiringOrganization as Record<string, unknown> | undefined;
  if (!org || typeof org.name !== "string" || !org.name)
    bad.push("hiringOrganization.name is missing");
  const remote = ld.jobLocationType === "TELECOMMUTE";
  if (remote) {
    if (!ld.applicantLocationRequirements)
      bad.push("remote jobs need applicantLocationRequirements");
  } else {
    const locs = ([] as unknown[]).concat((ld.jobLocation as unknown) ?? []);
    if (!locs.length) bad.push("jobLocation is missing");
    for (const l of locs) {
      const a = (l as { address?: Record<string, unknown> })?.address;
      if (!a || typeof a.addressCountry !== "string" || typeof a.addressLocality !== "string")
        bad.push("jobLocation needs addressLocality and addressCountry");
    }
  }
  const sal = ld.baseSalary as { currency?: string; value?: Record<string, unknown> } | undefined;
  if (sal) {
    if (!/^[A-Z]{3}$/.test(sal.currency ?? ""))
      bad.push("baseSalary.currency must be a 3 letter code");
    const v = sal.value ?? {};
    if (v.minValue == null && v.maxValue == null && v.value == null)
      bad.push("baseSalary needs a value");
    if (typeof v.minValue === "number" && typeof v.maxValue === "number" && v.minValue > v.maxValue)
      bad.push("baseSalary minValue is above maxValue");
    if (!["HOUR", "DAY", "WEEK", "MONTH", "YEAR"].includes(String(v.unitText)))
      bad.push("baseSalary.unitText is not valid");
  }
  return bad;
}

export const plainDescription = (j: PublicJob) => mdToText(j.descriptionMd);

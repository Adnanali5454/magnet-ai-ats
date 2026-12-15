/** Data for the public careers pages (server side only). Everything returned here is safe for any visitor. */
import { getDb } from "../db/client";
import { CONSENT_PURPOSES, type ConsentPurposeDef } from "@/lib/careers";
import {
  jobPostingJsonLd,
  listPublicJobs,
  lookupPublicJob,
  type JobFilters,
  type PublicJob,
} from "./jobs";
import { recordView } from "./links";
import { publishedPage } from "./pages";
import { publicWorkspaceId, siteConfig } from "./site";

export interface PublicSite {
  companyName: string;
  companyUrl: string;
  logoUrl: string | null;
  tagline: string;
  grievanceEmail: string;
  baseUrl: string;
  accent: string;
}
async function site() {
  const db = getDb();
  const ws = await publicWorkspaceId(db);
  if (!ws) throw new Error("The careers site is not set up yet");
  const s = await siteConfig(db, ws);
  const pub: PublicSite = {
    companyName: s.companyName,
    companyUrl: s.companyUrl,
    logoUrl: s.logoUrl,
    tagline: s.tagline,
    grievanceEmail: s.grievanceEmail,
    baseUrl: s.baseUrl,
    accent: s.accent,
  };
  return { db, ws, s, pub };
}

export async function homeData(f: JobFilters) {
  const { db, ws, pub } = await site();
  const [page, list] = await Promise.all([publishedPage(db, ws), listPublicJobs(db, ws, f)]);
  return { site: pub, page, ...list };
}

export async function jobsData(f: JobFilters) {
  const { db, ws, pub } = await site();
  return { site: pub, ...(await listPublicJobs(db, ws, f)) };
}

export type JobPageData =
  | {
      state: "open";
      site: PublicSite;
      job: PublicJob;
      jsonLd: string;
      consents: ConsentPurposeDef[];
    }
  | { state: "gone" | "missing"; site: PublicSite };

export async function jobPageData(
  slug: string,
  src: string | null,
  countView: boolean,
): Promise<JobPageData> {
  const { db, ws, s, pub } = await site();
  const r = await lookupPublicJob(db, ws, slug);
  if (r.state !== "open") return { state: r.state, site: pub };
  if (countView) await recordView(db, ws, r.job.id, src).catch(() => undefined);
  return {
    state: "open",
    site: pub,
    job: r.job,
    jsonLd: JSON.stringify(jobPostingJsonLd(r.job, s)).replace(/</g, "\\u003c"),
    consents: [...CONSENT_PURPOSES],
  };
}

export async function siteData() {
  return (await site()).pub;
}

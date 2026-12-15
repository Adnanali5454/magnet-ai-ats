/** Job feeds, sitemap and robots.txt. Only open public jobs appear; a closed job disappears from every feed on the next request. */
import type { Db } from "../db/client";
import { mdToHtml, mdToText, stripControl } from "@/lib/careers";
import { jobPostingJsonLd, listPublicJobs, type PublicJob } from "./jobs";
import { siteConfig, type SiteConfig } from "./site";

export const xmlEscape = (s: string) =>
  stripControl(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
const cdata = (s: string) => `<![CDATA[${stripControl(s).replace(/\]\]>/g, "]]]]><![CDATA[>")}]]>`;

const jobUrl = (site: SiteConfig, j: PublicJob, extra = "") =>
  `${site.baseUrl}/careers/jobs/${j.slug}${extra}`;
/** Tracked apply link per feed, so applies from a board are attributed. */
const trackedUrl = (site: SiteConfig, j: PublicJob, src: string) =>
  `${site.baseUrl}/j/${j.slug}?src=${encodeURIComponent(src)}&cmp=feed`;

async function load(db: Db) {
  const site = await siteConfig(db);
  const { jobs } = await listPublicJobs(db, site.workspaceId);
  return { site, jobs };
}

export async function jobsJsonFeed(db: Db) {
  const { site, jobs } = await load(db);
  return {
    version: "1",
    generated_at: new Date().toISOString(),
    company: { name: site.companyName, url: site.companyUrl },
    jobs: jobs.map((j) => ({
      id: j.code,
      title: j.title,
      url: jobUrl(site, j),
      apply_url: trackedUrl(site, j, "job_feed"),
      team: j.team,
      employment_type: j.employmentType,
      work_mode: j.locationType,
      locations: j.locations,
      experience_years: { min: j.expMinYears, max: j.expMaxYears },
      salary: j.salary,
      skills: j.skills,
      description_html: mdToHtml(j.descriptionMd),
      description_text: mdToText(j.descriptionMd),
      posted_at: j.postedAt,
      valid_through: j.validThrough,
      structured_data: jobPostingJsonLd(j, site),
    })),
  };
}

export async function jobsXmlFeed(db: Db): Promise<string> {
  const { site, jobs } = await load(db);
  const items = jobs
    .map(
      (j) => `  <job>
    <id>${xmlEscape(j.code)}</id>
    <title>${cdata(j.title)}</title>
    <url>${xmlEscape(jobUrl(site, j))}</url>
    <apply_url>${xmlEscape(trackedUrl(site, j, "job_feed"))}</apply_url>
    <company>${cdata(site.companyName)}</company>
    <team>${cdata(j.team ?? "")}</team>
    <employment_type>${j.employmentType}</employment_type>
    <work_mode>${j.locationType}</work_mode>
${j.locations.map((l) => `    <location>${cdata(l)}</location>`).join("\n")}
${j.salary ? `    <salary currency="${xmlEscape(j.salary.currency)}" min="${j.salary.min ?? ""}" max="${j.salary.max ?? ""}" period="year"/>` : ""}
    <description>${cdata(mdToHtml(j.descriptionMd))}</description>
    <posted_at>${j.postedAt}</posted_at>
    <valid_through>${j.validThrough}</valid_through>
  </job>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<jobs generated_at="${new Date().toISOString()}">\n${items}\n</jobs>\n`;
}

const INDEED_TYPE: Record<string, string> = {
  full_time: "fulltime",
  intern: "internship",
  contract: "contract",
};
/** Indeed style XML (publisher, job with CDATA fields). Indeed's rules for home-grown ATS feeds changed in 2026: re-check before go-live. */
export async function indeedXmlFeed(db: Db): Promise<string> {
  const { site, jobs } = await load(db);
  const date = (iso: string) => new Date(iso).toUTCString();
  const items = jobs
    .map((j) => {
      const [city, state, country] = (j.locations[0] ?? "").split(",").map((x) => x.trim());
      return `  <job>
    <title>${cdata(j.title)}</title>
    <date>${cdata(date(j.postedAt))}</date>
    <referencenumber>${cdata(j.code)}</referencenumber>
    <url>${cdata(trackedUrl(site, j, "indeed"))}</url>
    <company>${cdata(site.companyName)}</company>
    <city>${cdata(city ?? "")}</city>
    <state>${cdata(state ?? "")}</state>
    <country>${cdata(country ?? "IN")}</country>
    <description>${cdata(mdToHtml(j.descriptionMd))}</description>
${j.salary ? `    <salary>${cdata([j.salary.min, j.salary.max].filter((x) => x != null).join(" - ") + ` ${j.salary.currency} a year`)}</salary>` : ""}
    <jobtype>${cdata(INDEED_TYPE[j.employmentType] ?? "fulltime")}</jobtype>
    <category>${cdata(j.team ?? "")}</category>
    <experience>${cdata(j.expMinYears != null ? `${j.expMinYears}+ years` : "")}</experience>
    <remotetype>${cdata(j.locationType === "remote" ? "Fully remote" : j.locationType === "hybrid" ? "Hybrid" : "")}</remotetype>
  </job>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="utf-8"?>\n<source>\n  <publisher>${xmlEscape(site.companyName)}</publisher>\n  <publisherurl>${xmlEscape(site.baseUrl)}</publisherurl>\n  <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>\n${items}\n</source>\n`;
}

export async function sitemapXml(db: Db): Promise<string> {
  const { site, jobs } = await load(db);
  const urls = [
    { loc: `${site.baseUrl}/careers`, mod: new Date().toISOString() },
    { loc: `${site.baseUrl}/careers/jobs`, mod: new Date().toISOString() },
    ...jobs.map((j) => ({ loc: jobUrl(site, j), mod: j.postedAt })),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .map(
      (u) => `  <url><loc>${xmlEscape(u.loc)}</loc><lastmod>${u.mod.slice(0, 10)}</lastmod></url>`,
    )
    .join("\n")}\n</urlset>\n`;
}

export function robotsTxt(site: { baseUrl: string }): string {
  return [
    "User-agent: *",
    // the staff app is never indexed; only the public careers surface is
    "Disallow: /",
    "Allow: /$",
    "Allow: /careers",
    "Allow: /j/",
    "Allow: /feeds/",
    "Allow: /sitemap.xml",
    "Disallow: /careers/applied",
    "Disallow: /api/",
    `Sitemap: ${site.baseUrl}/sitemap.xml`,
    "",
  ].join("\n");
}

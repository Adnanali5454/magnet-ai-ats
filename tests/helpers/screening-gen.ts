/**
 * INVENTED labelled applications for the screening eval: 5 job families, 40 applications each (200), with the shortlist a recruiter would
 * pick. Latent quality decides the text: strong people describe results for most criteria (some paraphrase, some use words outside the
 * rubric keywords), mid people cover half, weak people almost nothing, "stuffers" only list every keyword in a skills line, and some
 * resumes are long and irrelevant. Recruiter noise: one strong person skipped and one mid person picked per family.
 * No real people: names are mixed from short lists, companies do not exist.
 */
import { rng } from "./resume-gen";
import type { RubricCriterion } from "../../src/lib/screening";

export interface Family {
  key: string;
  title: string;
  criteria: (RubricCriterion & { strong: string[]; para: string[] })[];
}
const c = (
  label: string,
  weight: number,
  keywords: string[],
  strong: string[],
  para: string[],
) => ({
  key: label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .slice(0, 30),
  label,
  weight,
  keywords,
  strong,
  para,
});
export const FAMILIES: Family[] = [
  {
    key: "backend",
    title: "Backend Engineer",
    criteria: [
      c(
        "TypeScript and Node services",
        8,
        ["typescript", "node"],
        [
          "Built and shipped TypeScript and Node services handling 2 million requests a day.",
          "Owned a Node and TypeScript payments API end to end, 99.9% uptime.",
        ],
        ["Wrote server code in a typed JavaScript superset for a busy checkout flow."],
      ),
      c(
        "SQL and Postgres",
        6,
        ["sql", "postgres", "postgresql"],
        [
          "Designed Postgres schemas and tuned SQL queries, cutting p95 latency by 40%.",
          "Migrated 3 SQL reporting jobs to Postgres, saving 6 hours a week.",
        ],
        ["Optimised relational data stores for a reporting product."],
      ),
      c(
        "Led a team",
        4,
        ["led", "mentored", "managed team"],
        [
          "Led a team of 5 engineers and mentored three juniors.",
          "Managed team of 4 through two releases.",
        ],
        ["Guided newer colleagues through code reviews and pairing."],
      ),
      c(
        "Cloud and containers",
        3,
        ["aws", "docker", "kubernetes"],
        ["Moved 12 services to Docker on AWS, halving deploy time."],
        ["Packaged workloads for a public cloud with a managed orchestrator."],
      ),
    ],
  },
  {
    key: "sales",
    title: "Sales Executive",
    criteria: [
      c(
        "B2B sales and quota",
        8,
        ["sales", "quota", "closed"],
        [
          "Closed 14 enterprise deals and beat quota by 120% for two quarters.",
          "Owned a sales pipeline of 80 accounts and closed 9 of them.",
        ],
        ["Won new business customers month after month ahead of targets."],
      ),
      c(
        "Negotiation",
        5,
        ["negotiated", "negotiation"],
        ["Negotiated 3 multi-year contracts worth 40 lakh each."],
        ["Agreed commercial terms with procurement teams on large accounts."],
      ),
      c(
        "CRM discipline",
        3,
        ["crm", "salesforce", "hubspot"],
        ["Kept Salesforce clean for a team of 8 and ran weekly pipeline reviews."],
        ["Maintained accurate customer records and forecasts every week."],
      ),
      c(
        "Event sponsorship",
        4,
        ["sponsorship", "sponsor"],
        ["Sold 25 sponsorship packages for 6 live events."],
        ["Raised brand partner money for festivals and conferences."],
      ),
    ],
  },
  {
    key: "content",
    title: "Content Marketer",
    criteria: [
      c(
        "SEO",
        6,
        ["seo", "organic"],
        ["Grew organic traffic by 180% in a year with an SEO content plan."],
        ["Lifted search visibility with keyword research and on-page work."],
      ),
      c(
        "Copywriting",
        8,
        ["copy", "copywriting", "wrote"],
        ["Wrote 120 blog posts and 30 email sequences with a 28% open rate."],
        ["Produced long articles and campaign messages for many launches."],
      ),
      c(
        "Analytics",
        4,
        ["analytics", "ga4", "dashboard"],
        ["Built analytics dashboards in GA4 for 5 campaigns."],
        ["Tracked campaign results and reported weekly numbers."],
      ),
      c(
        "Social media",
        3,
        ["social", "instagram", "linkedin"],
        ["Ran Instagram and LinkedIn for 3 brands, 50,000 new followers."],
        ["Managed community channels and posting calendars."],
      ),
    ],
  },
  {
    key: "events",
    title: "Event Operations Manager",
    criteria: [
      c(
        "Event management",
        8,
        ["event", "events", "festival"],
        [
          "Managed 40 events for up to 5,000 attendees each.",
          "Delivered a 3 day festival with 120 staff on site.",
        ],
        ["Planned and ran large live experiences from brief to wrap."],
      ),
      c(
        "Vendor negotiation",
        5,
        ["vendor", "vendors", "supplier"],
        ["Negotiated with 30 vendors and cut costs by 15%."],
        ["Secured suppliers for stages, sound and catering at better rates."],
      ),
      c(
        "Budget ownership",
        5,
        ["budget", "budgets"],
        ["Owned a 2 crore budget across 12 events and finished 4% under."],
        ["Tracked spend against plan for every show."],
      ),
      c(
        "On-site team leadership",
        4,
        ["led", "team", "crew"],
        ["Led a crew of 60 on site across 3 cities."],
        ["Directed volunteers and staff during show days."],
      ),
    ],
  },
  {
    key: "design",
    title: "Brand Designer",
    criteria: [
      c(
        "Figma and UI design",
        6,
        ["figma", "ui", "interface"],
        ["Designed 40 screens in Figma for a ticketing app used by 200,000 people."],
        ["Created polished interface mockups for a mobile product."],
      ),
      c(
        "Brand identity",
        8,
        ["brand", "identity", "logo"],
        ["Built brand identity systems for 6 clients including logo and guidelines."],
        ["Developed visual systems and style rules for new companies."],
      ),
      c(
        "Portfolio of shipped work",
        5,
        ["portfolio", "shipped", "launched"],
        ["Portfolio of 15 launched campaigns, 3 won industry awards."],
        ["Showcase of finished client projects with measurable results."],
      ),
      c(
        "User research",
        3,
        ["research", "interviews", "usability"],
        ["Ran 25 user interviews and 4 usability tests."],
        ["Spoke to customers to learn what they needed."],
      ),
    ],
  },
];

const FIRST = [
  "Aarav",
  "Ananya",
  "Bhavna",
  "Chirag",
  "Divya",
  "Eshan",
  "Farhan",
  "Gauri",
  "Harsh",
  "Isha",
  "Jatin",
  "Kavya",
];
const LAST = ["Rao", "Nair", "Shah", "Das", "Mehta", "Iyer", "Khan", "Joshi", "Bose", "Menon"];
const FILLER = [
  "Maintained filing and records for the department.",
  "Attended weekly planning meetings and prepared minutes.",
  "Supported the office with travel bookings and supplies.",
  "Handled incoming calls and routed requests.",
  "Prepared monthly attendance summaries.",
];

export type Level = "strong" | "mid" | "weak" | "stuffer" | "irrelevant";
export interface LabelledApplication {
  id: string;
  family: string;
  level: Level;
  name: string;
  text: string;
  shortlisted: boolean;
}

export function generate(seed = 2026): LabelledApplication[] {
  const out: LabelledApplication[] = [];
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
  for (const fam of FAMILIES) {
    const levels: Level[] = [
      ...Array(8).fill("strong"),
      ...Array(12).fill("mid"),
      ...Array(12).fill("weak"),
      ...Array(4).fill("stuffer"),
      ...Array(4).fill("irrelevant"),
    ];
    levels.forEach((level, i) => {
      const name = `${pick(FIRST)} ${pick(LAST)}`;
      const lines = [
        name,
        `${pick(["Associate", "Specialist", "Executive", "Analyst"])} at ${pick(["Northwind Labs", "Bluebird Works", "Kestrel Studio", "Lumen Co"])}`,
      ];
      const describe = (cr: Family["criteria"][number]) =>
        lines.push(r() < 0.78 ? pick(cr.strong) : pick(cr.para));
      const crit = fam.criteria;
      if (level === "strong") (r() < 0.5 ? crit : crit.slice(0, 3)).forEach(describe);
      else if (level === "mid") {
        crit
          .filter((_, k) => (k + i) % 2 === 0)
          .forEach((cr) =>
            lines.push(
              r() < 0.5
                ? pick(cr.strong)
                : `Some exposure to ${cr.keywords?.[0] ?? cr.label} on small tasks.`,
            ),
          );
      } else if (level === "weak") lines.push(pick(FILLER), pick(FILLER));
      else if (level === "stuffer")
        lines.push(`Skills: ${crit.flatMap((cr) => cr.keywords ?? []).join(", ")}`);
      else for (let k = 0; k < 14; k++) lines.push(pick(FILLER));
      if (level !== "stuffer" && r() < 0.5)
        lines.push(
          `Skills: ${pick(["Excel", "Word", "Teamwork", "Time management"])}, ${pick(["Email", "Reporting", "Planning"])}`,
        );
      out.push({
        id: `${fam.key}-${i}`,
        family: fam.key,
        level,
        name,
        text: lines.join("\n"),
        shortlisted: false,
      });
    });
    // the recruiter's own shortlist: strong ones, minus one skipped, plus one mid pick
    const strong = out.filter((a) => a.family === fam.key && a.level === "strong");
    strong.slice(0, strong.length - 1).forEach((a) => (a.shortlisted = true));
    const mids = out.filter((a) => a.family === fam.key && a.level === "mid");
    mids[Math.floor(r() * mids.length)].shortlisted = true;
  }
  return out;
}

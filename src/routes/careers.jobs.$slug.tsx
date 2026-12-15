import { Link, createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ApplyForm } from "@/components/careers/ApplyForm";
import { expLabel, salaryLabel } from "@/components/careers/JobList";
import { Markdown } from "@/components/careers/Markdown";
import { loadCareersJob } from "@/lib/careers-api";
import { mdToText } from "@/lib/careers";

const search = z.object({
  src: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,39}$/)
    .optional()
    .catch(undefined),
  cmp: z
    .string()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,59}$/)
    .optional()
    .catch(undefined),
  tl: z
    .string()
    .regex(/^[a-z0-9]{8}$/)
    .optional()
    .catch(undefined),
});

export const Route = createFileRoute("/careers/jobs/$slug")({
  validateSearch: search,
  loaderDeps: ({ search }) => ({ src: search.src }),
  loader: ({ params, deps }) => loadCareersJob({ data: { slug: params.slug, src: deps.src } }),
  head: ({ loaderData }) => {
    const d = loaderData;
    if (!d || d.state !== "open")
      return { meta: [{ title: "Job closed" }, { name: "robots", content: "noindex" }] };
    const desc = mdToText(d.job.descriptionMd).replace(/\s+/g, " ").slice(0, 155);
    const url = `${d.site.baseUrl}/careers/jobs/${d.job.slug}`;
    const title = `${d.job.title} at ${d.site.companyName}`;
    return {
      meta: [
        { title },
        { name: "description", content: desc },
        { property: "og:title", content: title },
        { property: "og:description", content: desc },
        { property: "og:type", content: "article" },
        { property: "og:url", content: url },
        { name: "twitter:card", content: "summary" },
      ],
      links: [{ rel: "canonical", href: url }],
      scripts: [{ type: "application/ld+json", children: d.jsonLd }],
    };
  },
  component: JobPage,
});

const typeLabel = (t: string) =>
  t === "full_time" ? "Full time" : t === "intern" ? "Internship" : "Contract";
const modeLabel = (m: string) =>
  m === "remote" ? "Remote" : m === "hybrid" ? "Hybrid" : "On site";

function JobPage() {
  const d = Route.useLoaderData();
  const s = Route.useSearch();
  if (d.state !== "open")
    return (
      <div className="cs-wrap cs-section">
        <h1>{d.state === "gone" ? "This job is closed" : "We could not find this job"}</h1>
        <p>
          {d.state === "gone" ? "It is no longer taking applications." : "The link may be wrong."}{" "}
          Have a look at what is open now.
        </p>
        <Link to="/careers/jobs" className="cs-btn">
          See open jobs
        </Link>
      </div>
    );
  const j = d.job;
  return (
    <div className="cs-wrap">
      <p className="cs-crumbs">
        <Link to="/careers" className="cs-link" style={{ minHeight: 0 }}>
          Careers
        </Link>{" "}
        /{" "}
        <Link to="/careers/jobs" className="cs-link" style={{ minHeight: 0 }}>
          Jobs
        </Link>
      </p>
      <div className="cs-jobpage">
        <article>
          <h1>{j.title}</h1>
          <ul className="cs-meta" style={{ marginBottom: "1.25rem" }}>
            {j.team && <li>{j.team}</li>}
            <li>{j.locations.length ? j.locations.join(", ") : modeLabel(j.locationType)}</li>
            <li>{modeLabel(j.locationType)}</li>
            <li>{typeLabel(j.employmentType)}</li>
            {expLabel(j) && <li>{expLabel(j)}</li>}
            {j.salary && <li>{salaryLabel(j.salary)}</li>}
          </ul>
          <p>
            <a href="#apply" className="cs-btn">
              Apply now
            </a>
          </p>
          <Markdown src={j.descriptionMd} />
          {j.skills.length > 0 && (
            <>
              <h3>Skills we look for</h3>
              <ul className="cs-meta">
                {j.skills.map((k) => (
                  <li key={k} className="cs-chip">
                    {k}
                  </li>
                ))}
              </ul>
            </>
          )}
        </article>
        <aside className="cs-aside" id="apply" aria-label="Apply">
          <div className="cs-card">
            <ApplyForm job={j} consents={d.consents} attribution={s} />
          </div>
        </aside>
      </div>
    </div>
  );
}

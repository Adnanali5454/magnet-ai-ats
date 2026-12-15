import { createFileRoute } from "@tanstack/react-router";
import { JobList } from "@/components/careers/JobList";
import { loadCareersJobs } from "@/lib/careers-api";
import { jobSearch } from "@/lib/careers-search";

export const Route = createFileRoute("/careers/jobs/")({
  validateSearch: jobSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => loadCareersJobs({ data: deps }),
  head: ({ loaderData, match }) => ({
    meta: [
      { title: `All jobs at ${loaderData?.site.companyName ?? "our company"}` },
      {
        name: "description",
        content: `Search and filter every open role at ${loaderData?.site.companyName ?? "our company"}.`,
      },
      ...(Object.keys(match.search ?? {}).length
        ? [{ name: "robots", content: "noindex,follow" }]
        : []),
    ],
    links: loaderData
      ? [{ rel: "canonical", href: `${loaderData.site.baseUrl}/careers/jobs` }]
      : [],
  }),
  component: function Jobs() {
    const d = Route.useLoaderData();
    const search = Route.useSearch();
    return (
      <div style={{ paddingTop: "1rem" }}>
        <JobList
          base="/careers/jobs"
          heading="All open jobs"
          view={{ jobs: d.jobs, total: d.total, facets: d.facets, filters: search }}
        />
      </div>
    );
  },
});

import { createFileRoute } from "@tanstack/react-router";
import { PageRender } from "@/components/careers/PageRender";
import { loadCareersHome } from "@/lib/careers-api";
import { jobSearch } from "@/lib/careers-search";

export const Route = createFileRoute("/careers/")({
  validateSearch: jobSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => loadCareersHome({ data: deps }),
  head: ({ loaderData, match }) => {
    const d = loaderData;
    const title = d ? `Careers at ${d.site.companyName}` : "Careers";
    const desc = d ? `${d.site.tagline}. See open roles at ${d.site.companyName}.` : "Open roles";
    return {
      meta: [
        { title },
        { name: "description", content: desc },
        { property: "og:title", content: title },
        { property: "og:description", content: desc },
        { property: "og:type", content: "website" },
        ...(Object.keys(match.search ?? {}).length
          ? [{ name: "robots", content: "noindex,follow" }]
          : []),
      ],
      links: d ? [{ rel: "canonical", href: `${d.site.baseUrl}/careers` }] : [],
    };
  },
  component: Home,
});

function Home() {
  const d = Route.useLoaderData();
  const search = Route.useSearch();
  return (
    <PageRender
      data={d.page}
      view={{ jobs: d.jobs, total: d.total, facets: d.facets, filters: search }}
    />
  );
}

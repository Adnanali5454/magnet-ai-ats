import { Outlet, createFileRoute } from "@tanstack/react-router";
import "@/components/careers/careers.css";
import { CareersLayout } from "@/components/careers/Layout";
import { loadCareersSite } from "@/lib/careers-api";

/** Public careers site: its own layout, no staff shell, no login. */
export const Route = createFileRoute("/careers")({
  loader: () => loadCareersSite(),
  head: ({ loaderData }) => ({
    meta: [
      { name: "theme-color", content: loaderData?.accent ?? "#001f31" },
      { property: "og:site_name", content: loaderData?.companyName ?? "Careers" },
    ],
  }),
  component: CareersShell,
  errorComponent: () => (
    <div className="cs-root" style={{ padding: "3rem 1rem", textAlign: "center" }}>
      <h1>Something went wrong</h1>
      <p>Please try again in a moment.</p>
    </div>
  ),
  notFoundComponent: () => <NotFoundBody />,
});

function NotFoundBody() {
  const site = Route.useLoaderData();
  return (
    <CareersLayout site={site}>
      <div className="cs-wrap cs-section">
        <h1>We could not find that page</h1>
        <p>
          <a className="cs-link" href="/careers/jobs">
            See all open jobs
          </a>
        </p>
      </div>
    </CareersLayout>
  );
}

function CareersShell() {
  const site = Route.useLoaderData();
  return (
    <CareersLayout site={site}>
      <Outlet />
    </CareersLayout>
  );
}

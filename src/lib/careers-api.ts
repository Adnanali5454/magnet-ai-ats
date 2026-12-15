/** Server functions the public careers pages call from their loaders (they run on the server; the browser never sees the database code). */
import { createServerFn } from "@tanstack/react-start";

export interface JobQuery {
  q?: string;
  location?: string;
  type?: string;
  team?: string;
  mode?: string;
  exp?: number;
}
const toFilters = (d: JobQuery) => ({
  q: d.q,
  location: d.location,
  type: d.type,
  team: d.team,
  workMode: d.mode,
  exp: d.exp,
});

export const loadCareersHome = createServerFn({ method: "GET" })
  .validator((d: JobQuery) => d)
  .handler(async ({ data }) =>
    (await import("@/server/careers/public-data")).homeData(toFilters(data)),
  );

export const loadCareersJobs = createServerFn({ method: "GET" })
  .validator((d: JobQuery) => d)
  .handler(async ({ data }) =>
    (await import("@/server/careers/public-data")).jobsData(toFilters(data)),
  );

export const loadCareersJob = createServerFn({ method: "GET" })
  .validator((d: { slug: string; src?: string }) => d)
  .handler(async ({ data }) => {
    const { getRequestHeader, setResponseStatus } = await import("@tanstack/react-start/server");
    const ua = getRequestHeader("user-agent") ?? "";
    const purpose = getRequestHeader("sec-purpose") ?? getRequestHeader("purpose") ?? "";
    const bot =
      /bot|crawl|spider|preview|slurp|facebookexternalhit|lighthouse/i.test(ua) ||
      /prefetch/i.test(purpose);
    const r = await (
      await import("@/server/careers/public-data")
    ).jobPageData(data.slug, data.src ?? null, !bot);
    if (r.state === "gone") setResponseStatus(410);
    else if (r.state === "missing") setResponseStatus(404);
    return r;
  });

export const loadCareersSite = createServerFn({ method: "GET" }).handler(async () =>
  (await import("@/server/careers/public-data")).siteData(),
);

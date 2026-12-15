/**
 * Request gate in front of the page router (src/start.ts):
 *   - /careers/jobs/<slug> of a job that was published and is now closed, on hold, hidden or expired answers 410 Gone;
 *     a job that never was public (or does not exist) answers 404. Both before any page is rendered, so crawlers drop it fast.
 *   - on the careers host (CAREERS_HOST_PREFIX, default "careers.") the staff app is not reachable: only the public surface answers.
 */
import { getDb } from "../db/client";
import { lookupPublicJob } from "./jobs";
import { careersHostPrefix, publicWorkspaceId } from "./site";
import { codeFromSlug } from "@/lib/careers";

const page = (status: number, title: string, text: string) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title><style>body{font-family:system-ui,sans-serif;max-width:36rem;margin:15vh auto;padding:0 1rem;line-height:1.6;color:#14202b}a{color:#0a5560}</style></head><body><h1>${title}</h1><p>${text}</p><p><a href="/careers/jobs">See all open jobs</a></p></body></html>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "public, max-age=300",
      },
    },
  );

export const isCareersHost = (host: string | null) =>
  !!host && careersHostPrefix().length > 0 && host.toLowerCase().startsWith(careersHostPrefix());

/** Paths the careers host serves. Everything else on that host is a 404 (the staff app lives on the main host). */
const PUBLIC_PREFIXES = [
  "/careers",
  "/j/",
  "/feeds/",
  "/sitemap.xml",
  "/robots.txt",
  "/api/careers/",
  "/api/health",
  "/assets/",
  "/favicon",
  "/_serverFn",
  "/@",
  "/src/",
  "/node_modules/",
  "/_build",
];

export async function careersGate(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (isCareersHost(host) && url.pathname !== "/") {
    const ok = PUBLIC_PREFIXES.some((p) => url.pathname.startsWith(p));
    if (!ok) return page(404, "Page not found", "This address does not have a page.");
  }
  const m = /^\/careers\/jobs\/([^/]+)\/?$/.exec(url.pathname);
  if (m && (request.method === "GET" || request.method === "HEAD")) {
    let slug = m[1];
    try {
      slug = decodeURIComponent(slug);
    } catch {
      return page(404, "Job not found", "The link may be wrong.");
    }
    if (!codeFromSlug(slug)) return page(404, "Job not found", "The link may be wrong.");
    const db = getDb();
    const ws = await publicWorkspaceId(db);
    if (!ws) return null;
    const r = await lookupPublicJob(db, ws, slug);
    if (r.state === "gone")
      return page(410, "This job is closed", "It is no longer taking applications.");
    if (r.state === "missing") return page(404, "Job not found", "The link may be wrong.");
  }
  return null;
}

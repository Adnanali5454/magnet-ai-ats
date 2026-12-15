/* eslint-disable @typescript-eslint/no-explicit-any */
/** Phase 1 part C resources: careers site page and settings, tracked links, source stats, JobPosting check. Docs: docs/mcp-tools/careers.md. */
import { z } from "zod";
import { actorFromAuth } from "../ats/actor";
import { need, type Actor } from "../ats/ctx";
import { loadJob } from "../ats/jobs";
import * as P from "../careers/pages";
import * as L from "../careers/links";
import { jobPostingJsonLd, toPublicJob, validateJobPosting } from "../careers/jobs";
import { getSiteSettings, setSiteSettings, siteConfig, SiteSettingsInput } from "../careers/site";
import { defineRoute, type RouteContext } from "./router";

const Obj = z.record(z.string(), z.unknown());
const actor = (ctx: RouteContext<any, any>): Actor =>
  actorFromAuth(
    ctx.db,
    ctx.auth,
    ctx.auth.keyId.startsWith("session") ? "web" : "api",
    ctx.request.headers.get("x-forwarded-for")?.split(",")[0]?.trim(),
  );
type Def = Parameters<typeof defineRoute>[0];
const r = (
  d: Omit<Def, "handler" | "response" | "tag"> & {
    response?: z.ZodType;
    handler: (a: Actor, ctx: RouteContext<any, any>) => Promise<any>;
  },
) =>
  defineRoute({
    ...d,
    tag: "Careers",
    response: d.response ?? Obj,
    async handler(ctx) {
      return { data: await d.handler(actor(ctx), ctx) };
    },
  } as Def);

r({
  method: "GET",
  path: "/careers/page",
  operationId: "getCareersPage",
  summary: "The careers home page: draft, live version and version history",
  scope: "read",
  handler: (a) => P.getPages(a),
});
r({
  method: "PUT",
  path: "/careers/page/draft",
  operationId: "saveCareersPageDraft",
  summary:
    "Save the careers page draft (Puck JSON). dry_run checks and counts blocks without saving",
  scope: "write",
  body: P.SaveDraftInput,
  handler: (a, c) => P.saveDraft(a, c.body),
});
r({
  method: "DELETE",
  path: "/careers/page/draft",
  operationId: "discardCareersPageDraft",
  summary: "Throw away the unpublished draft",
  scope: "write",
  handler: (a) => P.discardDraft(a),
});
r({
  method: "POST",
  path: "/careers/page/publish",
  operationId: "publishCareersPage",
  summary:
    "Publish the draft, or roll back by publishing an older version. Magnet Admin and Recruiter",
  scope: "write",
  body: z.object({ version_id: z.string().uuid().optional(), dry_run: z.boolean().optional() }),
  handler: (a, c) => P.publishPage(a, { versionId: c.body.version_id, dry_run: c.body.dry_run }),
});
r({
  method: "GET",
  path: "/careers/settings",
  operationId: "getCareersSettings",
  summary: "Company name, logo, grievance contact, apply e-mail domain and feed addresses",
  scope: "read",
  handler: (a) => getSiteSettings(a),
});
r({
  method: "PUT",
  path: "/careers/settings",
  operationId: "setCareersSettings",
  summary: "Change the careers site settings (dry_run supported)",
  scope: "write",
  body: SiteSettingsInput,
  handler: (a, c) => setSiteSettings(a, c.body),
});
r({
  method: "GET",
  path: "/careers/channels",
  operationId: "listLinkChannels",
  summary: "Channels the link builder offers",
  scope: "read",
  response: z.array(Obj),
  handler: (a) => L.channelsFor(a),
});
r({
  method: "PATCH",
  path: "/jobs/{id}/careers",
  operationId: "setJobCareers",
  summary: "Show or hide an open job on the public careers site and set its apply-by date",
  scope: "write",
  body: L.JobCareersInput,
  handler: (a, c) => L.setJobCareers(a, c.params.id, c.body),
});
r({
  method: "GET",
  path: "/jobs/{id}/sources",
  operationId: "jobSourceStats",
  summary:
    "Views, clicks and applies per channel, tracked links and apply e-mail addresses of a job",
  scope: "read",
  handler: (a, c) => L.jobSourceStats(a, c.params.id),
});
r({
  method: "POST",
  path: "/jobs/{id}/links",
  operationId: "createTrackedLink",
  summary:
    "Make (or fetch) the tracked link, QR code and apply e-mail for a channel and campaign (dry_run supported)",
  scope: "write",
  body: L.LinkInput,
  handler: (a, c) => L.createLink(a, c.params.id, c.body),
});
r({
  method: "GET",
  path: "/jobs/{id}/job-posting",
  operationId: "getJobPosting",
  summary:
    "The Google for Jobs JobPosting data of a job and any problems found (only for jobs that are public)",
  scope: "read",
  handler: async (a, c) => {
    need(a, "careers.manage");
    const j = await loadJob(a, c.params.id);
    const site = await siteConfig(a.db, a.workspaceId);
    const ld = jobPostingJsonLd(toPublicJob(j), site);
    return {
      public: j.status === "open" && j.descriptionStatus === "approved" && j.careersVisible,
      json_ld: ld,
      problems: validateJobPosting(ld),
    };
  },
});

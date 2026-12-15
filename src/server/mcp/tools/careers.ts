/* eslint-disable @typescript-eslint/no-explicit-any */
/** Phase 1 part C MCP tools: careers site page and settings, public jobs, tracked links, source stats, JobPosting check. Docs: docs/mcp-tools/careers.md. */
import { z } from "zod";
import { actorFromAuth } from "../../ats/actor";
import { need, type Actor } from "../../ats/ctx";
import { loadJob } from "../../ats/jobs";
import * as L from "../../careers/links";
import * as P from "../../careers/pages";
import { jobPostingJsonLd, toPublicJob, validateJobPosting } from "../../careers/jobs";
import {
  getSiteSettings,
  setSiteSettings,
  siteConfig,
  SiteSettingsInput,
} from "../../careers/site";
import { registerMcpTool, SCOPE_READ, SCOPE_WRITE, type ToolContext } from "../registry";

const GROUP = "careers";
const dry_run = z
  .boolean()
  .default(true)
  .describe("true (default) only shows what would happen; set false to do it");
const uuid = z.string().uuid();

function read<S extends z.ZodRawShape>(d: {
  name: string;
  title: string;
  description: string;
  shape?: S;
  run(a: Actor, args: z.infer<z.ZodObject<S>>): Promise<unknown>;
}) {
  registerMcpTool({
    name: d.name,
    group: GROUP,
    title: d.title,
    description: d.description,
    scope: SCOPE_READ,
    readOnly: true,
    input: d.shape ? z.object(d.shape) : undefined,
    run: (args: any, ctx: ToolContext) => d.run(actorFromAuth(ctx.db, ctx.auth, "mcp"), args ?? {}),
  });
}
function write<S extends z.ZodRawShape>(d: {
  name: string;
  title: string;
  description: string;
  shape?: S;
  run(a: Actor, args: z.infer<z.ZodObject<S>> & { dry_run: boolean }): Promise<unknown>;
}) {
  registerMcpTool({
    name: d.name,
    group: GROUP,
    title: d.title,
    description: `${d.description} Changes data: dry_run defaults to true.`,
    scope: SCOPE_WRITE,
    input: z.object({ ...(d.shape ?? ({} as S)), dry_run } as any),
    run: (args: any, ctx: ToolContext) => d.run(actorFromAuth(ctx.db, ctx.auth, "mcp"), args),
  });
}

read({
  name: "careers_page_get",
  title: "Get the careers page",
  description:
    "The draft, the live version and the version history of the careers home page (Puck JSON).",
  run: (a) => P.getPages(a),
});
write({
  name: "careers_page_save_draft",
  title: "Save the careers page draft",
  description:
    "Saves Puck JSON as the draft. Unknown blocks and unsafe links are removed. Nothing goes public until careers_page_publish.",
  shape: { data: z.record(z.string(), z.unknown()), note: z.string().max(200).optional() },
  run: (a, x) => P.saveDraft(a, { data: x.data, note: x.note, dry_run: x.dry_run }),
});
write({
  name: "careers_page_publish",
  title: "Publish the careers page",
  description:
    "Publishes the draft, or an older version (rollback) when version_id is given. Magnet Admin and Recruiter only.",
  shape: { version_id: uuid.optional() },
  run: (a, x) => P.publishPage(a, { versionId: x.version_id, dry_run: x.dry_run }),
});
read({
  name: "careers_settings_get",
  title: "Get careers settings",
  description:
    "Company name, logo, grievance contact, apply e-mail domain and public feed addresses.",
  run: (a) => getSiteSettings(a),
});
write({
  name: "careers_settings_set",
  title: "Change careers settings",
  description: "Updates the public careers settings.",
  shape: SiteSettingsInput.omit({ dry_run: true }).shape,
  run: (a, x) => setSiteSettings(a, x as any),
});
write({
  name: "careers_job_visibility_set",
  title: "Show or hide a job on the careers site",
  description: "Sets whether an open job is listed publicly, and its apply-by date.",
  shape: {
    job_id: uuid,
    careers_visible: z.boolean().optional(),
    valid_through: z.string().datetime().nullable().optional(),
  },
  run: (a, x) =>
    L.setJobCareers(a, x.job_id, {
      careers_visible: x.careers_visible,
      valid_through: x.valid_through,
      dry_run: x.dry_run,
    }),
});
read({
  name: "careers_job_posting_check",
  title: "Check a job's Google for Jobs data",
  description:
    "Builds the JobPosting structured data for a job and lists any problems (missing or invalid fields).",
  shape: { job_id: uuid },
  async run(a, x) {
    need(a, "careers.manage");
    const j = await loadJob(a, x.job_id);
    const site = await siteConfig(a.db, a.workspaceId);
    const ld = jobPostingJsonLd(toPublicJob(j), site);
    return {
      public: j.status === "open" && j.descriptionStatus === "approved" && j.careersVisible,
      json_ld: ld,
      problems: validateJobPosting(ld),
    };
  },
});
read({
  name: "tracked_link_channels",
  title: "List link channels",
  description: "Channels the tracked link builder offers.",
  run: (a) => L.channelsFor(a),
});
write({
  name: "tracked_link_create",
  title: "Make a tracked link",
  description:
    "Makes (or returns) the tracked link, QR code (SVG) and unique apply e-mail address for a job, channel and optional campaign.",
  shape: {
    job_id: uuid,
    channel: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/),
    campaign: z
      .string()
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,59}$/)
      .optional(),
  },
  run: (a, x) =>
    L.createLink(a, x.job_id, { channel: x.channel, campaign: x.campaign, dry_run: x.dry_run }),
});
read({
  name: "job_source_stats",
  title: "Source stats for a job",
  description:
    "Views, clicks and applies per channel, every tracked link with its counts, and the apply e-mail addresses of a job.",
  shape: { job_id: uuid },
  run: (a, x) => L.jobSourceStats(a, x.job_id),
});

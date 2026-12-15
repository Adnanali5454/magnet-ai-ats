/* eslint-disable @typescript-eslint/no-explicit-any */
/** Phase 5 part B MCP tools: capture channels. Docs: docs/mcp-tools/capture.md. Writes default to dry_run. Approving a drafted reply is web-only. */
import { z } from "zod";
import { listDrafts } from "../../capture/drafts";
import { dashboard, errorQueue } from "../../capture/health";
import { linkedinStatus, shareKit, sharePost } from "../../capture/linkedin";
import { commitPaste, previewPaste } from "../../capture/paste";
import { replayEvent, replayFailed, replayRaw } from "../../capture/replay";
import * as S from "../../capture/service";
import {
  SyncInput,
  createSync,
  deleteSync,
  listSyncs,
  runSync,
  updateSync,
} from "../../capture/sheets";
import { need } from "../../ats/ctx";
import { mcpGroup, uuid } from "./p4-kit";

const { read, write } = mcpGroup("capture");
const channel = z.enum(["mailbox", "meta", "linkedin", "whatsapp", "paste", "sheets"]);

read({
  name: "capture_dashboard",
  title: "Capture dashboard",
  description:
    "Per channel health (ok, warning, error, off, not set up), last event, counts for 24 hours, the lost-lead guard and Meta lead latency.",
  run: (a) => dashboard(a),
});
read({
  name: "capture_events",
  title: "Capture events",
  description: "The capture ledger, newest first. Contact details are never included.",
  shape: {
    channel: channel.optional(),
    status: z
      .string()
      .max(80)
      .optional()
      .describe("comma separated: received, processing, done, duplicate, skipped, failed, dead"),
    limit: z.number().int().min(1).max(200).optional(),
  },
  run: (a, x) => S.listEvents(a, x),
});
read({
  name: "capture_dead_letters",
  title: "Dead-letter view",
  description: "Events that failed five times or can never succeed, with the plain reason.",
  run: async (a) => ({ events: await errorQueue(a, "dead") }),
});
read({
  name: "capture_error_queue",
  title: "Retry queue",
  description: "Failed events waiting for their next try.",
  run: async (a) => ({ events: await errorQueue(a, "failed") }),
});
read({
  name: "capture_channel_get",
  title: "Capture channel settings",
  description:
    "Settings of one channel and the addresses to paste into the provider (secrets are never shown).",
  shape: { channel },
  run: (a, x) => S.getChannel(a, x.channel),
});
read({
  name: "capture_mailbox_health",
  title: "Jobs mailbox health",
  description: "Whether Magnet can read the jobs mailbox.",
  run: (a) => S.mailboxHealthNow(a),
});
read({
  name: "capture_meta_health",
  title: "Meta lead capture health",
  description:
    "Token, webhook subscription and whether leads are still arriving while ads are live.",
  run: (a) => S.metaHealthNow(a),
});
read({
  name: "capture_meta_forms",
  title: "Meta lead forms",
  description: "The page's lead forms and whether each is mapped to a job.",
  run: (a) => S.metaForms(a),
});
read({
  name: "capture_linkedin_status",
  title: "LinkedIn access",
  description:
    "Which LinkedIn permissions are granted; comment capture says 'Waiting for LinkedIn access' until LinkedIn grants r_organization_social.",
  run: async (a) => {
    need(a, "capture.view");
    return linkedinStatus(a.db, a.workspaceId);
  },
});
read({
  name: "capture_linkedin_share_kit",
  title: "LinkedIn share kit",
  description:
    "Ready to post text, tracked link, apply address and share window link for an open job. Posts nothing.",
  shape: { job_id: uuid, campaign: z.string().max(60).optional() },
  run: (a, x) => shareKit(a, x.job_id, x.campaign),
});
read({
  name: "capture_paste_preview",
  title: "Preview pasted profiles",
  description:
    "Shows what Magnet reads in pasted text (one profile, several separated by ---, or many 'name, email, phone' lines). Saves nothing.",
  shape: {
    text: z.string().min(3).max(500000),
    source: z.enum(["paste", "linkedin_comment"]).default("paste"),
  },
  run: (a, x) => previewPaste(a, { text: x.text, source: x.source }),
});
read({
  name: "capture_sheets_list",
  title: "Sheet syncs",
  description: "Google Sheets and Excel Online syncs.",
  run: async (a) => ({ syncs: await listSyncs(a) }),
});
read({
  name: "capture_drafts_list",
  title: "Drafted replies",
  description:
    "Replies waiting for a person (consent prompts, welcome notes). Approving needs the web app.",
  shape: { status: z.enum(["draft", "approved", "sent", "discarded"]).default("draft") },
  run: async (a, x) => ({ drafts: await listDrafts(a, x.status) }),
});

write({
  name: "capture_event_retry",
  title: "Retry a capture event",
  description: "Tries a failed or dead event again.",
  shape: { event_id: uuid },
  run: (a, x, dr) => S.retryOne(a, x.event_id, dr),
});
write({
  name: "capture_event_replay",
  title: "Replay a capture event",
  description:
    "Runs a stored event again. A finished event is refused unless force is true; intake still never makes a second candidate.",
  shape: { event_id: uuid, force: z.boolean().default(false) },
  run: (a, x, dr) => replayEvent(a, x.event_id, { force: x.force, dryRun: dr }),
});
write({
  name: "capture_replay_failed",
  title: "Retry all failed events",
  description: "Retries every failed and dead event of a channel, optionally inside a time window.",
  shape: {
    channel: channel.optional(),
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
  },
  run: (a, x, dr) =>
    replayFailed(a, {
      channel: x.channel,
      from: x.from ? new Date(x.from) : undefined,
      to: x.to ? new Date(x.to) : undefined,
      dryRun: dr,
    }),
});
write({
  name: "capture_replay_raw",
  title: "Replay a saved webhook body",
  description:
    "Feeds a saved Meta or Gupshup webhook body back through the receiver. Events already seen are skipped by id.",
  shape: { channel: z.enum(["meta", "whatsapp"]), body: z.string().min(2).max(1000000) },
  run: (a, x, dr) => replayRaw(a, x.channel, x.body, { dryRun: dr }),
});
write({
  name: "capture_channel_save",
  title: "Save capture channel settings",
  description:
    "Merges settings into a channel (job, pool, Meta form field maps, ads live flag, mailbox alias ...).",
  shape: {
    channel,
    config: z.record(z.string(), z.unknown()).optional(),
    enabled: z.boolean().optional(),
  },
  run: (a, x, dr) => S.putChannel(a, x.channel, { config: x.config, enabled: x.enabled }, dr),
});
write({
  name: "capture_mailbox_poll",
  title: "Read the jobs mailbox now",
  description:
    "Looks for new mail and turns CVs into applications. The dry run only counts new mail.",
  run: (a, _x, dr) => S.pollNow(a, dr),
});
write({
  name: "capture_mailbox_push",
  title: "Turn on mailbox push",
  description:
    "Asks the mail provider to push new-mail notifications. Polling keeps working either way.",
  shape: { target: z.string().max(300).optional().describe("Gmail only: the Pub/Sub topic name") },
  run: (a, x, dr) => S.enablePush(a, x.target, dr),
});
write({
  name: "capture_meta_subscribe",
  title: "Subscribe the page to lead webhooks",
  description: "Subscribes the Meta app to the page's leadgen field.",
  run: (a, _x, dr) => S.metaSubscribe(a, dr),
});
write({
  name: "leads_meta_backfill",
  title: "Backfill Meta leads",
  description:
    "Pulls leads per form since a time to recover missed webhooks. Leads already received are skipped by id.",
  shape: { since: z.string().datetime().optional(), form_id: z.string().max(40).optional() },
  run: (a, x, dr) => S.backfillNow(a, x, dr),
});
write({
  name: "capture_linkedin_share",
  title: "Post a job to LinkedIn",
  description:
    "Posts the share text through the LinkedIn connector. Needs the sharing permission. The dry run shows the exact post.",
  shape: {
    job_id: uuid,
    text: z.string().max(3000).optional(),
    as: z.enum(["organization", "member"]).optional(),
    campaign: z.string().max(60).optional(),
  },
  run: (a, x, dr) => sharePost(a, x.job_id, x, dr),
});
write({
  name: "leads_linkedin_capture",
  title: "Capture LinkedIn comments by paste",
  description:
    "Previews (dry_run, the default) comments of a personal LinkedIn post (name and email per line). Agents cannot save them: consent is confirmed by a person in the web app (Capture > Paste), where each person with an email is saved and a welcome note is drafted for a person to approve.",
  shape: {
    text: z.string().min(3).max(500000),
    job_id: uuid.optional(),
  },
  run: (a, x, dr) =>
    commitPaste(
      a,
      {
        text: x.text,
        source: "linkedin_comment",
        jobId: x.job_id,
        consentConfirmed: false,
      },
      dr,
      { viaSession: false },
    ),
});
write({
  name: "capture_paste",
  title: "Save pasted profiles",
  description:
    "Dry-runs (the default) a paste of profiles, resumes or lines: shows how many people would be saved. Agents cannot save them, because consent is a person's confirmation in the web app (Capture > Paste).",
  shape: {
    text: z.string().min(3).max(500000),
    job_id: uuid.optional(),
    pool_id: uuid.optional(),
  },
  run: (a, x, dr) =>
    commitPaste(
      a,
      {
        text: x.text,
        source: "paste",
        jobId: x.job_id,
        poolId: x.pool_id,
        consentConfirmed: false,
      },
      dr,
      { viaSession: false },
    ),
});
write({
  name: "capture_sheet_create",
  title: "Create a sheet sync",
  description:
    "Ties a Google Sheet or Excel Online workbook to a job: import rows as candidates, or export a pipeline snapshot (no contact details).",
  shape: SyncInput.shape,
  run: (a, x, dr) => createSync(a, x, dr),
});
write({
  name: "capture_sheet_update",
  title: "Change a sheet sync",
  description: "Changes a sheet sync (mapping, tab, job, schedule, on/off).",
  shape: {
    id: uuid,
    name: z.string().max(120).optional(),
    tab: z.string().max(100).optional(),
    sheet_ref: z.string().max(300).optional(),
    job_id: uuid.nullable().optional(),
    mapping: z.record(z.string(), z.string()).optional(),
    enabled: z.boolean().optional(),
    every_minutes: z.number().int().min(5).max(1440).optional(),
  },
  run: (a, x, dr) => {
    const { id, ...p } = x;
    return updateSync(a, id, p as any, dr);
  },
});
write({
  name: "capture_sheet_delete",
  title: "Delete a sheet sync",
  description: "Removes a sheet sync. Candidates already imported stay.",
  shape: { id: uuid },
  run: (a, x, dr) => deleteSync(a, x.id, dr),
});
write({
  name: "capture_sheet_run",
  title: "Run a sheet sync",
  description: "Runs a sheet sync now. The dry run reads the sheet and reports what it would do.",
  shape: { id: uuid },
  run: async (a, x, dr) => {
    need(a, "capture.manage");
    return runSync(a.db, a.workspaceId, x.id, { dryRun: dr, actor: a });
  },
});

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Phase 5 part B: capture channels over HTTP. Dashboard, event ledger, retry and replay, channel settings, mailbox, Meta Lead Ads, LinkedIn,
 * paste capture, sheet syncs and reply drafts. Writes take dry_run. Approving a drafted reply needs the signed-in web session: a person decides.
 * Docs: docs/CAPTURE.md, docs/mcp-tools/capture.md.
 */
import { z } from "zod";
import { E, need } from "../ats/ctx";
import { decideDraft, listDrafts } from "../capture/drafts";
import { dashboard, errorQueue } from "../capture/health";
import { shareKit, sharePost, linkedinStatus } from "../capture/linkedin";
import { commitPaste, previewPaste } from "../capture/paste";
import { replayEvent, replayFailed, replayRaw } from "../capture/replay";
import * as S from "../capture/service";
import {
  SyncInput,
  createSync,
  deleteSync,
  listSyncs,
  runSync,
  updateSync,
} from "../capture/sheets";
import { dry, isSession, routeIn } from "./p4-kit";

const r = routeIn("Capture");
const idParam = z.string().uuid();

r({
  method: "GET",
  path: "/capture/dashboard",
  operationId: "captureDashboard",
  summary:
    "Per channel health, last event, error queue size, lost-lead guard and Meta lead latency",
  scope: "read",
  handler: (a) => dashboard(a),
});
r({
  method: "GET",
  path: "/capture/events",
  operationId: "captureEvents",
  summary:
    "The capture ledger: every inbound event with its status. Contact details are never included",
  scope: "read",
  query: z.object({
    channel: z.string().max(20).optional(),
    status: z.string().max(80).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(50),
  }),
  handler: (a, c) => S.listEvents(a, c.query),
});
r({
  method: "GET",
  path: "/capture/dead-letters",
  operationId: "captureDeadLetters",
  summary: "Events that failed five times or can never succeed, with the plain reason",
  scope: "read",
  handler: async (a) => ({ events: await errorQueue(a, "dead") }),
});
r({
  method: "GET",
  path: "/capture/error-queue",
  operationId: "captureErrorQueue",
  summary: "Events waiting to be retried, with the next try time",
  scope: "read",
  handler: async (a) => ({ events: await errorQueue(a, "failed") }),
});
r({
  method: "GET",
  path: "/capture/events/{id}",
  operationId: "captureEvent",
  summary: "One capture event",
  scope: "read",
  handler: (a, c) => S.eventDetail(a, idParam.parse(c.params.id)),
});
r({
  method: "POST",
  path: "/capture/events/{id}/retry",
  operationId: "captureRetry",
  summary: "Try a failed or dead event again now",
  scope: "write",
  body: dry.partial().default({}),
  handler: (a, c) => S.retryOne(a, idParam.parse(c.params.id), !!c.body?.dry_run),
});
r({
  method: "POST",
  path: "/capture/events/{id}/replay",
  operationId: "captureReplay",
  summary:
    "Run one stored event again. A finished event is refused unless force is true; intake still never makes a second candidate",
  scope: "write",
  body: z
    .object({ force: z.boolean().default(false), dry_run: z.boolean().default(false) })
    .default({ force: false, dry_run: false }),
  handler: (a, c) =>
    replayEvent(a, idParam.parse(c.params.id), { force: c.body.force, dryRun: c.body.dry_run }),
});
r({
  method: "POST",
  path: "/capture/replay/failed",
  operationId: "captureReplayFailed",
  summary: "Retry every failed and dead event of a channel, optionally inside a time window",
  scope: "write",
  body: z
    .object({
      channel: z.string().max(20).optional(),
      from: z.string().datetime().optional(),
      to: z.string().datetime().optional(),
      dry_run: z.boolean().default(false),
    })
    .default({ dry_run: false }),
  handler: (a, c) =>
    replayFailed(a, {
      channel: c.body.channel,
      from: c.body.from ? new Date(c.body.from) : undefined,
      to: c.body.to ? new Date(c.body.to) : undefined,
      dryRun: c.body.dry_run,
    }),
});
r({
  method: "POST",
  path: "/capture/replay/raw",
  operationId: "captureReplayRaw",
  summary:
    "Feed a saved webhook body (Meta or Gupshup) back through the receiver. Events already seen are skipped by id",
  scope: "write",
  body: z.object({
    channel: z.enum(["meta", "whatsapp"]),
    body: z.string().min(2).max(1_000_000),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) => replayRaw(a, c.body.channel, c.body.body, { dryRun: c.body.dry_run }),
});

r({
  method: "GET",
  path: "/capture/channels/{channel}",
  operationId: "captureChannel",
  summary: "Settings of one channel and what to paste into the provider",
  scope: "read",
  handler: (a, c) => S.getChannel(a, c.params.channel),
});
r({
  method: "PUT",
  path: "/capture/channels/{channel}",
  operationId: "saveCaptureChannel",
  summary:
    "Change a channel's settings (job, pool, form field maps, ads live flag ...). Merged into the current settings",
  scope: "write",
  body: z.object({
    config: z.record(z.string(), z.unknown()).optional(),
    enabled: z.boolean().optional(),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) =>
    S.putChannel(
      a,
      c.params.channel,
      { config: c.body.config, enabled: c.body.enabled },
      c.body.dry_run,
    ),
});

r({
  method: "POST",
  path: "/capture/mailbox/poll",
  operationId: "captureMailboxPoll",
  summary: "Read the jobs mailbox now. dry_run only counts the new mail",
  scope: "write",
  body: dry.partial().default({}),
  handler: (a, c) => S.pollNow(a, !!c.body?.dry_run),
});
r({
  method: "GET",
  path: "/capture/mailbox/health",
  operationId: "captureMailboxHealth",
  summary: "Can Magnet read the jobs mailbox",
  scope: "read",
  handler: (a) => S.mailboxHealthNow(a),
});
r({
  method: "POST",
  path: "/capture/mailbox/push",
  operationId: "captureMailboxPush",
  secretResponse: true,
  summary:
    "Ask the mail provider to push new-mail notifications (polling keeps working either way)",
  scope: "write",
  body: z
    .object({ target: z.string().max(300).optional(), dry_run: z.boolean().default(false) })
    .default({ dry_run: false }),
  handler: (a, c) => S.enablePush(a, c.body.target, c.body.dry_run, { showSecret: isSession(c) }),
});

r({
  method: "GET",
  path: "/capture/meta/forms",
  operationId: "captureMetaForms",
  summary: "The page's lead forms and whether each is mapped",
  scope: "read",
  handler: (a) => S.metaForms(a),
});
r({
  method: "GET",
  path: "/capture/meta/health",
  operationId: "captureMetaHealth",
  summary: "Token, webhook subscription and whether leads are arriving",
  scope: "read",
  handler: (a) => S.metaHealthNow(a),
});
r({
  method: "POST",
  path: "/capture/meta/subscribe",
  operationId: "captureMetaSubscribe",
  summary: "Subscribe the page to lead webhooks",
  scope: "write",
  body: dry.partial().default({}),
  handler: (a, c) => S.metaSubscribe(a, !!c.body?.dry_run),
});
r({
  method: "POST",
  path: "/capture/meta/backfill",
  operationId: "captureMetaBackfill",
  summary:
    "Pull leads per form since a time to recover missed webhooks. Leads already received are skipped",
  scope: "write",
  body: z
    .object({
      since: z.string().datetime().optional(),
      form_id: z.string().max(40).optional(),
      dry_run: z.boolean().default(false),
    })
    .default({ dry_run: false }),
  handler: (a, c) =>
    S.backfillNow(a, { since: c.body.since, form_id: c.body.form_id }, c.body.dry_run),
});

r({
  method: "GET",
  path: "/capture/linkedin/status",
  operationId: "captureLinkedinStatus",
  summary: "Which LinkedIn permissions are granted and what is waiting for LinkedIn access",
  scope: "read",
  handler: async (a) => {
    need(a, "capture.view");
    return linkedinStatus(a.db, a.workspaceId);
  },
});
r({
  method: "POST",
  path: "/capture/linkedin/share-kit",
  operationId: "captureLinkedinShareKit",
  summary:
    "A ready to post kit for an open job: text, tracked link, apply address, QR and LinkedIn's share window link. Posts nothing",
  scope: "read",
  body: z.object({ job_id: z.string().uuid(), campaign: z.string().max(60).optional() }),
  handler: (a, c) => shareKit(a, c.body.job_id, c.body.campaign),
});
r({
  method: "POST",
  path: "/capture/linkedin/share",
  operationId: "captureLinkedinShare",
  summary:
    "Post a job to LinkedIn through the connector. Needs the sharing permission; dry_run shows the exact post",
  scope: "write",
  body: z.object({
    job_id: z.string().uuid(),
    text: z.string().max(3000).optional(),
    as: z.enum(["organization", "member"]).optional(),
    campaign: z.string().max(60).optional(),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) => sharePost(a, c.body.job_id, c.body, c.body.dry_run),
});

const PasteBody = z.object({
  text: z.string().min(3).max(500_000),
  source: z.enum(["paste", "linkedin_comment"]).default("paste"),
  job_id: z.string().uuid().nullable().optional(),
  pool_id: z.string().uuid().nullable().optional(),
});
r({
  method: "POST",
  path: "/capture/paste/preview",
  operationId: "capturePastePreview",
  summary: "Show what Magnet reads in pasted text. Saves nothing",
  scope: "read",
  body: PasteBody,
  handler: (a, c) =>
    previewPaste(a, {
      text: c.body.text,
      source: c.body.source,
      jobId: c.body.job_id,
      poolId: c.body.pool_id,
    }),
});
r({
  method: "POST",
  path: "/capture/paste",
  operationId: "capturePaste",
  summary:
    "Save pasted profiles, resumes or lines through intake after the recruiter confirmed consent (web session only; API keys can dry-run)",
  scope: "write",
  body: PasteBody.extend({
    consent_confirmed: z.boolean(),
    only: z.array(z.number().int().min(0)).max(500).optional(),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) =>
    commitPaste(
      a,
      {
        text: c.body.text,
        source: c.body.source,
        jobId: c.body.job_id,
        poolId: c.body.pool_id,
        consentConfirmed: c.body.consent_confirmed,
        only: c.body.only,
      },
      c.body.dry_run,
      { viaSession: isSession(c) },
    ),
});

r({
  method: "GET",
  path: "/capture/sheets",
  operationId: "listSheetSyncs",
  summary: "Google Sheets and Excel Online syncs",
  scope: "read",
  handler: async (a) => ({ syncs: await listSyncs(a) }),
});
r({
  method: "POST",
  path: "/capture/sheets",
  operationId: "createSheetSync",
  summary: "Tie a sheet to a job: import rows as candidates, or export a pipeline snapshot",
  scope: "write",
  body: SyncInput.and(dry),
  handler: async (a, c) => {
    const { dry_run, ...i } = c.body;
    return { __created: true, data: await createSync(a, i, dry_run) } as any;
  },
});
r({
  method: "PATCH",
  path: "/capture/sheets/{id}",
  operationId: "updateSheetSync",
  summary: "Change a sheet sync",
  scope: "write",
  body: SyncInput.partial().and(dry),
  handler: (a, c) => {
    const { dry_run, ...p } = c.body;
    return updateSync(a, c.params.id, p, dry_run);
  },
});
r({
  method: "DELETE",
  path: "/capture/sheets/{id}",
  operationId: "deleteSheetSync",
  summary: "Remove a sheet sync (imported candidates stay)",
  scope: "write",
  handler: (a, c) => deleteSync(a, c.params.id),
});
r({
  method: "POST",
  path: "/capture/sheets/{id}/run",
  operationId: "runSheetSync",
  summary: "Run a sheet sync now. dry_run reads the sheet and reports what it would do",
  scope: "write",
  body: dry.partial().default({}),
  handler: async (a, c) => {
    need(a, "capture.manage");
    return runSync(a.db, a.workspaceId, idParam.parse(c.params.id), {
      dryRun: !!c.body?.dry_run,
      actor: a,
    });
  },
});

r({
  method: "GET",
  path: "/capture/drafts",
  operationId: "captureDrafts",
  summary: "Replies Magnet drafted for a person to approve (consent prompts, welcome notes)",
  scope: "read",
  query: z.object({ status: z.enum(["draft", "approved", "sent", "discarded"]).default("draft") }),
  handler: async (a, c) => ({ drafts: await listDrafts(a, c.query.status) }),
});
r({
  method: "POST",
  path: "/capture/drafts/{id}/decide",
  operationId: "decideCaptureDraft",
  summary:
    "Approve (sends the message) or discard a drafted reply. Needs the signed-in web app: a person decides",
  scope: "write",
  body: z.object({ decision: z.enum(["approve", "discard"]), dry_run: z.boolean().default(false) }),
  handler: async (a, c) => {
    if (!isSession(c))
      throw E.forbidden(
        "Approving a message needs the signed-in web app. An API key cannot send to candidates.",
      );
    return decideDraft(a, idParam.parse(c.params.id), c.body.decision, c.body.dry_run);
  },
});

/** Capture jobs (Phase 5 part B): process one event, the lost-lead sweep, mailbox poll, Meta backfill and health, LinkedIn comments, sheet syncs. */
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import { connectors, workspaces } from "../../db/schema";
import { log } from "../../log";
import { buildContext } from "../../connectors/instance";
import { alertIfStuck } from "../../capture/health";
import { touchChannel, purgePayloads } from "../../capture/ledger";
import { pollLinkedinComments } from "../../capture/linkedin";
import { mailboxReady, pollMailbox } from "../../capture/mailbox/ingest";
import { backfillLeads, metaHealth } from "../../capture/meta";
import { processEvent, sweepDue } from "../../capture/process";
import { runDueSyncs } from "../../capture/sheets";
import type { Channel } from "../../capture/common";
import { defineJob } from "../registry";

async function eachWorkspace<T>(fn: (id: string) => Promise<T>) {
  const db = getDb();
  const rows = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.active, true));
  const out: T[] = [];
  for (const w of rows) out.push(await fn(w.id));
  return out;
}

/** A channel job failing must show on the dashboard, and must not stop the other workspaces or channels. */
async function guarded(workspaceId: string, channel: Channel, fn: () => Promise<unknown>) {
  try {
    return await fn();
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    log.warn("capture job failed", { channel, error: message.slice(0, 200) });
    await touchChannel(getDb(), workspaceId, channel, {
      lastErrorAt: new Date(),
      lastError: message.slice(0, 300),
    });
    return { error: message.slice(0, 200) };
  }
}

export const captureProcessEvent = defineJob({
  name: "capture.process_event",
  label: "Save a captured lead",
  description:
    "Runs one captured event (a lead, an e-mail, a WhatsApp file, a sheet row) through intake. Failures are retried with a wait and then go to the dead-letter view.",
  payload: z.object({ eventId: z.string().uuid() }),
  singletonKey: (p) => p.eventId,
  retryLimit: 0, // the ledger owns retries so they show on the dashboard
  expireInSeconds: 600,
  concurrency: Number(process.env.MAGNET_CAPTURE_CONCURRENCY ?? 4),
  async handler(p) {
    return processEvent(getDb(), p.eventId);
  },
});

export const captureSweep = defineJob({
  name: "capture.sweep",
  label: "Lost-lead guard",
  description:
    "Every minute: processes any captured event that nobody picked up or whose retry time has come, and alerts if something stays stuck for 15 minutes.",
  payload: z.object({}),
  schedule: { cron: "* * * * *" },
  retryLimit: 0,
  expireInSeconds: 300,
  async handler() {
    const db = getDb();
    const r = await sweepDue(db);
    await eachWorkspace((id) => alertIfStuck(db, id));
    return r;
  },
});

export const captureMailboxPoll = defineJob({
  name: "capture.mailbox_poll",
  label: "Read the jobs mailbox",
  description:
    "Every 2 minutes (and when the mail provider pushes a notification): finds new mail in the jobs mailbox and turns CVs into applications.",
  payload: z.object({}).passthrough(),
  schedule: { cron: "*/2 * * * *" },
  singleton: true,
  retryLimit: 0,
  expireInSeconds: 300,
  async handler() {
    const db = getDb();
    const rs = await eachWorkspace((id) =>
      guarded(id, "mailbox", async () =>
        (await mailboxReady(db, id)) ? pollMailbox(db, id) : { skipped: "not set up" },
      ),
    );
    return { workspaces: rs.length };
  },
});

export const captureMetaBackfill = defineJob({
  name: "capture.meta_backfill",
  label: "Meta leads backfill",
  description:
    "Every 30 minutes: pulls recent leads per form from Meta so a missed webhook never loses a lead.",
  payload: z.object({}),
  schedule: { cron: "*/30 * * * *" },
  retryLimit: 0,
  expireInSeconds: 600,
  async handler() {
    const db = getDb();
    await eachWorkspace(async (id) => {
      const ctx = await buildContext(db, id, "meta");
      const [c] = await db
        .select({ enabled: connectors.enabled })
        .from(connectors)
        .where(and(eq(connectors.workspaceId, id), eq(connectors.type, "meta")));
      if (!ctx.credentials.access_token || !c?.enabled) return null;
      return guarded(id, "meta", () => backfillLeads(db, id));
    });
    return { ok: true };
  },
});

export const captureMetaHealth = defineJob({
  name: "capture.meta_health",
  label: "Meta lead capture health",
  description:
    "Every 15 minutes: checks the Meta token and webhook subscription, and alerts when no lead arrives for too long while ads are marked live.",
  payload: z.object({}),
  schedule: { cron: "*/15 * * * *" },
  retryLimit: 0,
  expireInSeconds: 300,
  async handler() {
    const db = getDb();
    await eachWorkspace(async (id) => {
      const ctx = await buildContext(db, id, "meta");
      if (!ctx.credentials.access_token) return null;
      return guarded(id, "meta", () => metaHealth(db, id));
    });
    return { ok: true };
  },
});

export const captureLinkedinPoll = defineJob({
  name: "capture.linkedin_poll",
  label: "LinkedIn comments",
  description:
    "Every 10 minutes: reads comments of tracked company page posts. Does nothing until LinkedIn has granted comment access and the setting is on.",
  payload: z.object({}),
  schedule: { cron: "*/10 * * * *" },
  retryLimit: 0,
  expireInSeconds: 300,
  async handler() {
    const db = getDb();
    await eachWorkspace((id) => guarded(id, "linkedin", () => pollLinkedinComments(db, id)));
    return { ok: true };
  },
});

export const captureSheetsSync = defineJob({
  name: "capture.sheets_sync",
  label: "Sheet sync",
  description:
    "Every 5 minutes: runs the Google Sheets and Excel Online syncs that are due (import rows as candidates, export a pipeline snapshot).",
  payload: z.object({}),
  schedule: { cron: "*/5 * * * *" },
  retryLimit: 0,
  expireInSeconds: 600,
  async handler() {
    return runDueSyncs(getDb());
  },
});

export const capturePurgePayloads = defineJob({
  name: "capture.purge_payloads",
  label: "Empty old capture payloads",
  description:
    "Daily: removes the raw payload of finished capture events older than 30 days (MAGNET_CAPTURE_PAYLOAD_DAYS). The event row stays for the audit trail.",
  payload: z.object({}),
  schedule: { cron: "20 3 * * *" },
  retryLimit: 0,
  expireInSeconds: 300,
  async handler() {
    return { emptied: await purgePayloads(getDb()) };
  },
});

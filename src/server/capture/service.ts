/** Actor-level facade over the capture modules: what REST, MCP and the web app call. Permission checks live here. */
import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Actor } from "../ats/ctx";
import { E, audit, need } from "../ats/ctx";
import { buildContext } from "../connectors/instance";
import { siteConfig } from "../careers/site";
import { captureEvents } from "../db/schema";
import { appUrl } from "../env";
import { isChannel, type Channel } from "./common";
import { channelSummaries } from "./health";
import { blindSafeEvents } from "./blind-safe";
import { eventView, getEvent, recentEvents } from "./ledger";
import { backfillLeads, listForms, metaHealth, subscribePage } from "./meta";
import { buildAdapter, mailboxReady, pollMailbox } from "./mailbox/ingest";
import { retryEvent } from "./process";
import { channelRow, getConfig, getState, patchState, setConfig, setSecretState } from "./settings";

export const channelOf = (v: string): Channel => {
  if (!isChannel(v)) throw E.invalid(`Unknown channel "${v}"`);
  return v;
};

export async function listEvents(
  actor: Actor,
  f: { channel?: string; status?: string; limit?: number },
) {
  need(actor, "capture.view");
  const rows = await recentEvents(actor.db, actor.workspaceId, {
    channel: f.channel ? channelOf(f.channel) : undefined,
    status: f.status ? f.status.split(",") : undefined,
    limit: f.limit,
  });
  return { events: await blindSafeEvents(actor.db, rows.map(eventView)) };
}

export async function eventDetail(actor: Actor, id: string) {
  need(actor, "capture.view");
  const e = await getEvent(actor.db, actor.workspaceId, id);
  if (!e) throw E.notFound("No such event");
  return (await blindSafeEvents(actor.db, [eventView(e)]))[0]; // the raw payload holds contact details and is never returned
}

export async function retryOne(actor: Actor, id: string, dryRun = false) {
  need(actor, "capture.manage");
  const e = await getEvent(actor.db, actor.workspaceId, id);
  if (!e) throw E.notFound("No such event");
  if (dryRun) return { dry_run: true, would: "process the event again", status: e.status };
  const r = await retryEvent(actor.db, actor.workspaceId, id, {
    userId: actor.userId,
    label: actor.label,
  });
  return { id, status: r?.status ?? "missing", claimed: r?.claimed ?? false };
}

export async function getChannel(actor: Actor, channel: string) {
  need(actor, "capture.view");
  const c = channelOf(channel);
  const row = await channelRow(actor.db, actor.workspaceId, c);
  const cfg = await getConfig(actor.db, actor.workspaceId, c);
  const site = await siteConfig(actor.db, actor.workspaceId);
  return {
    channel: c,
    enabled: row?.enabled ?? true,
    config: cfg,
    defaults: { alias_domain: site.applyEmailDomain },
    setup: await setupInfo(actor, c),
  };
}

export async function putChannel(
  actor: Actor,
  channel: string,
  input: { config?: unknown; enabled?: boolean },
  dryRun = false,
) {
  need(actor, "capture.manage");
  const c = channelOf(channel);
  const current = await getConfig(actor.db, actor.workspaceId, c);
  const merged = { ...(current as object), ...((input.config as object) ?? {}) };
  if (dryRun) return { dry_run: true, would: `save the ${c} settings`, config: merged };
  const saved = await setConfig(actor.db, actor.workspaceId, c, merged, input.enabled);
  await audit(actor, "capture.channel_saved", "capture_channel", c, undefined, {
    enabled: input.enabled,
    keys: Object.keys((input.config as object) ?? {}),
  });
  return { channel: c, config: saved };
}

/** What the person must paste into Meta, Gupshup and the mail provider. Secrets are never included. */
async function setupInfo(actor: Actor, c: Channel) {
  const base = appUrl().replace(/\/$/, "");
  if (c === "meta") {
    const ctx = await buildContext(actor.db, actor.workspaceId, "meta");
    return {
      callback_url: `${base}/api/hooks/capture/meta`,
      subscribe_field: "leadgen",
      verify_token_set: !!ctx.credentials.verify_token,
      app_secret_set: !!ctx.credentials.app_secret,
      token_set: !!ctx.credentials.access_token,
      page_id: (ctx.config.pageId as string | undefined) ?? null,
    };
  }
  if (c === "whatsapp") {
    const ctx = await buildContext(actor.db, actor.workspaceId, "gupshup");
    return {
      callback_url: `${base}/api/hooks/capture/whatsapp?token=<your inbound token>`,
      inbound_token_set: !!ctx.credentials.inbound_token,
      note: "Paste this callback address in Gupshup, with the inbound token you set in the connector.",
    };
  }
  if (c === "mailbox") {
    const st = await getState(actor.db, actor.workspaceId, "mailbox");
    return {
      notification_url: `${base}/api/hooks/capture/mailbox`,
      push_enabled: !!st.pushExpiresAt,
      push_expires_at: (st.pushExpiresAt as string | undefined) ?? null,
      last_poll_at: (st.lastPollAt as string | undefined) ?? null,
      ready: await mailboxReady(actor.db, actor.workspaceId),
    };
  }
  return {};
}

// ---- mailbox ------------------------------------------------------------------------------------------------------------------------

export async function pollNow(actor: Actor, dryRun = false) {
  need(actor, "capture.manage");
  if (!(await mailboxReady(actor.db, actor.workspaceId)))
    throw E.invalid(
      "The jobs mailbox is not ready: switch on Microsoft 365 or Google Workspace and set the mailbox address.",
    );
  const r = await pollMailbox(actor.db, actor.workspaceId, { dryRun });
  if (!dryRun)
    await audit(actor, "capture.mailbox_polled", "capture_channel", "mailbox", undefined, {
      recorded: r.recorded,
    });
  return dryRun
    ? { dry_run: true, would: `read ${r.listed} message(s) since ${r.since}`, ...r }
    : r;
}

export async function mailboxHealthNow(actor: Actor) {
  need(actor, "capture.view");
  const cfg = await getConfig(actor.db, actor.workspaceId, "mailbox");
  const adapter = await buildAdapter(actor.db, actor.workspaceId, cfg);
  return adapter.health();
}

/** Ask the provider to push new-mail notifications (Graph change notifications; Gmail watch needs a Pub/Sub topic name in `target`). Polling keeps working either way. */
export async function enablePush(
  actor: Actor,
  target: string | undefined,
  dryRun = false,
  opts: { showSecret?: boolean } = {},
) {
  need(actor, "capture.manage");
  const cfg = await getConfig(actor.db, actor.workspaceId, "mailbox");
  const url = `${appUrl().replace(/\/$/, "")}/api/hooks/capture/mailbox`;
  if (dryRun)
    return {
      dry_run: true,
      would:
        cfg.provider === "google"
          ? "start a Gmail watch on the Pub/Sub topic you give"
          : `ask Microsoft to post new-mail notifications to ${url}`,
    };
  const adapter = await buildAdapter(actor.db, actor.workspaceId, cfg);
  if (!adapter.subscribe) throw E.invalid("This provider cannot push");
  const secret = randomBytes(24).toString("base64url");
  await setSecretState(actor.db, actor.workspaceId, "mailbox", "pushSecret", secret);
  const sub = await adapter.subscribe(cfg.provider === "google" ? (target ?? "") : url, secret);
  await patchState(actor.db, actor.workspaceId, "mailbox", {
    pushSubscriptionId: sub.id,
    pushExpiresAt: sub.expiresAt.toISOString(),
  });
  await audit(actor, "capture.mailbox_push_enabled", "capture_channel", "mailbox", undefined, {
    provider: cfg.provider,
  });
  return {
    enabled: true,
    expires_at: sub.expiresAt.toISOString(),
    push_endpoint:
      cfg.provider === "google"
        ? `${url}?token=<shown once in the Pub/Sub subscription you create>`
        : url,
    // the secret is shown once, to a person in the web app, and never to an agent or an API key
    ...(cfg.provider === "google" && opts.showSecret ? { push_secret: secret } : {}),
  };
}

// ---- meta ------------------------------------------------------------------------------------------------------------------------------

export async function backfillNow(
  actor: Actor,
  input: { since?: string; form_id?: string },
  dryRun = false,
) {
  need(actor, "capture.manage");
  const since = input.since ? new Date(input.since) : undefined;
  if (since && Number.isNaN(since.getTime())) throw E.invalid("since must be a date and time");
  const r = await backfillLeads(actor.db, actor.workspaceId, {
    since,
    formId: input.form_id,
    dryRun,
  });
  if (!dryRun)
    await audit(actor, "capture.meta_backfill", "capture_channel", "meta", undefined, { ...r });
  return dryRun ? { dry_run: true, would: `fetch ${r.fetched} lead(s) since ${r.since}`, ...r } : r;
}

export async function metaHealthNow(actor: Actor) {
  need(actor, "capture.view");
  return metaHealth(actor.db, actor.workspaceId, new Date(), false);
}

export async function metaForms(actor: Actor) {
  need(actor, "capture.manage");
  const ctx = await buildContext(actor.db, actor.workspaceId, "meta");
  const page = ctx.config.pageId as string | undefined;
  if (!page) throw E.invalid("Set the page id in the Meta connector first");
  const cfg = await getConfig(actor.db, actor.workspaceId, "meta");
  const forms = await listForms(ctx, page);
  return {
    forms: forms.map((f: { id: string; name: string; status: string }) => ({
      ...f,
      mapped: !!cfg.forms[f.id],
    })),
  };
}

export async function metaSubscribe(actor: Actor, dryRun = false) {
  need(actor, "capture.manage");
  const ctx = await buildContext(actor.db, actor.workspaceId, "meta");
  const page = ctx.config.pageId as string | undefined;
  if (!page) throw E.invalid("Set the page id in the Meta connector first");
  if (dryRun) return { dry_run: true, would: `subscribe page ${page} to leadgen` };
  const ok = await subscribePage(ctx, page);
  await audit(actor, "capture.meta_subscribed", "capture_channel", "meta", undefined, { page });
  return { subscribed: ok };
}

export async function summaries(actor: Actor) {
  need(actor, "capture.view");
  return { channels: await channelSummaries(actor.db, actor.workspaceId) };
}

export async function eventCountsByStatus(actor: Actor, channel: Channel) {
  need(actor, "capture.view");
  const rows = await actor.db
    .select({ status: captureEvents.status })
    .from(captureEvents)
    .where(
      and(eq(captureEvents.workspaceId, actor.workspaceId), eq(captureEvents.channel, channel)),
    );
  const out: Record<string, number> = {};
  for (const r of rows) out[r.status] = (out[r.status] ?? 0) + 1;
  return out;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Meta Lead Ads (Facebook and Instagram). Flow: Meta posts a `leadgen` change to /api/hooks/capture/meta (signature checked), we write the
 * lead id to the ledger and answer 200, then fetch the lead from the Graph API, map the form's fields and run intake. A backfill pulls
 * leads per form for missed webhooks; both paths share one idempotency key (the leadgen id), so a lead can never be counted twice.
 * Graph version, field names and the webhook shape follow Meta's Lead Ads docs; the exact permissions and app review needs must be
 * confirmed in Meta's current docs (leads_retrieval, pages_manage_metadata, pages_show_list, pages_read_engagement).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Db } from "../db/client";
import { buildContext } from "../connectors/instance";
import { channelGate } from "./gate";
import type { ConnectorContext, TestResult } from "../connectors/types";
import { sendOpsAlert } from "../monitoring/alerts";
import { emit } from "../webhooks/outbound";
import { PermanentError, asString, safeCampaign } from "./common";
import { recordEvent, reviveExhausted, type EventRow } from "./ledger";
import { dispatchEvent, type HandlerResult } from "./process";
import { channelRow, getConfig, getState, patchState, type MetaConfig } from "./settings";
import { submitCaptured } from "./submit";

export const META_API = "https://graph.facebook.com/v21.0";
const LEAD_FIELDS =
  "id,created_time,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,field_data,platform,is_organic";
/** Meta's webhook tester sends this id; there is no lead behind it */
const TEST_LEAD_ID = "444444444444";

// ---- webhook security ----------------------------------------------------------------------------------------------------------

/** X-Hub-Signature-256: "sha256=" + hex HMAC-SHA256 of the raw body with the app secret. Compared in constant time. */
export function verifyMetaSignature(
  raw: string,
  header: string | null,
  appSecret: string,
): boolean {
  if (!header || !appSecret) return false;
  const given = Buffer.from(header.replace(/^sha256=/i, "").trim(), "utf8");
  const want = Buffer.from(
    createHmac("sha256", appSecret).update(raw, "utf8").digest("hex"),
    "utf8",
  );
  return given.length === want.length && timingSafeEqual(given, want);
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** The GET Meta sends once when the webhook is saved: echo hub.challenge when hub.verify_token is ours. */
export function answerChallenge(
  params: URLSearchParams,
  verifyToken: string | undefined,
): string | null {
  if (!verifyToken || params.get("hub.mode") !== "subscribe") return null;
  const t = params.get("hub.verify_token") ?? "";
  return safeEqual(t, verifyToken) ? (params.get("hub.challenge") ?? "") : null;
}

export interface LeadRef {
  leadgenId: string;
  pageId?: string;
  formId?: string;
  adId?: string;
  adgroupId?: string;
  createdTime?: number;
}

export function parseWebhook(body: any): LeadRef[] {
  const out: LeadRef[] = [];
  if (!body || body.object !== "page") return out;
  for (const entry of Array.isArray(body.entry) ? body.entry : [])
    for (const ch of Array.isArray(entry.changes) ? entry.changes : []) {
      if (ch?.field !== "leadgen" || !ch.value?.leadgen_id) continue;
      const v = ch.value;
      out.push({
        leadgenId: String(v.leadgen_id),
        pageId: v.page_id ? String(v.page_id) : entry.id ? String(entry.id) : undefined,
        formId: v.form_id ? String(v.form_id) : undefined,
        adId: v.ad_id ? String(v.ad_id) : undefined,
        adgroupId: v.adgroup_id ? String(v.adgroup_id) : undefined,
        createdTime: Number(v.created_time) || undefined,
      });
    }
  return out;
}

export interface WebhookReply {
  status: number;
  body: Record<string, unknown> | string;
}

/** POST from Meta. Writes every lead to the ledger BEFORE answering, so a crash after the 200 cannot lose one. */
export async function receiveMetaWebhook(
  db: Db,
  workspaceId: string,
  raw: string,
  headers: Headers,
): Promise<WebhookReply> {
  const ctx = await buildContext(db, workspaceId, "meta");
  const secret = ctx.credentials.app_secret;
  if (!ctx.connectorId || !secret) return { status: 503, body: { error: "Meta is not set up" } };
  if (!verifyMetaSignature(raw, headers.get("x-hub-signature-256"), secret))
    return { status: 401, body: { error: "Invalid signature" } };
  // switched off (the channel or the connector): ask Meta to retry later (it retries for a day or more) and let the backfill catch the rest
  if (!(await channelGate(db, workspaceId, "meta")).open)
    return { status: 503, body: { error: "Meta capture is switched off" } };
  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    return { status: 400, body: { error: "Body must be JSON" } };
  }
  const leads = parseWebhook(body);
  let recorded = 0;
  for (const l of leads) {
    const test = l.leadgenId === TEST_LEAD_ID;
    const rec = await recordEvent(db, {
      workspaceId,
      channel: "meta",
      kind: "lead",
      externalId: l.leadgenId,
      occurredAt: l.createdTime ? new Date(l.createdTime * 1000) : null,
      payload: {
        leadgen_id: l.leadgenId,
        page_id: l.pageId,
        form_id: l.formId,
        ad_id: l.adId,
        adgroup_id: l.adgroupId,
        via: "webhook",
      },
      status: test ? "skipped" : "received",
      reason: test ? "Meta test event (no lead behind it)" : undefined,
    });
    if (rec.fresh && !test) {
      recorded++;
      await dispatchEvent(db, rec.id);
    }
  }
  return { status: 200, body: { received: leads.length, recorded } };
}

// ---- Graph API --------------------------------------------------------------------------------------------------------------------

const authHeaders = (ctx: ConnectorContext) => ({
  authorization: `Bearer ${ctx.credentials.access_token}`,
});

export interface MetaLead {
  id: string;
  created_time?: string;
  ad_id?: string;
  ad_name?: string;
  adset_id?: string;
  adset_name?: string;
  campaign_id?: string;
  campaign_name?: string;
  form_id?: string;
  platform?: string;
  is_organic?: boolean;
  field_data?: { name: string; values: string[] }[];
}

/** Retryable: network, 429, 5xx, expired or refused token. Permanent: the lead cannot be read at all (4xx other than auth). */
export async function fetchLead(ctx: ConnectorContext, leadgenId: string): Promise<MetaLead> {
  const res = await ctx.fetch(
    `${META_API}/${encodeURIComponent(leadgenId)}?fields=${LEAD_FIELDS}`,
    { headers: authHeaders(ctx) },
    { action: "fetch_lead", mask: [ctx.credentials.access_token ?? ""] },
  );
  if (res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 500)
    throw new Error(`Meta answered HTTP ${res.status} when fetching a lead`);
  if (res.status >= 400)
    throw new PermanentError(
      `Meta cannot return this lead (HTTP ${res.status}). It may have been deleted or the app lacks leads_retrieval.`,
    );
  return (await res.json()) as MetaLead;
}

// ---- mapping ------------------------------------------------------------------------------------------------------------------------

const DEFAULT_MAP: Record<string, string> = {
  full_name: "fullName",
  name: "fullName",
  first_name: "firstName",
  last_name: "lastName",
  email: "email",
  work_email: "email",
  phone_number: "phone",
  phone: "phone",
  work_phone_number: "phone",
  city: "city",
  company_name: "currentCompany",
  job_title: "currentTitle",
  linkedin: "linkedin",
  linkedin_url: "linkedin",
};
/** Never stored, even when a form asks: protected or needlessly sensitive. */
const NEVER = new Set([
  "date_of_birth",
  "gender",
  "marital_status",
  "relationship_status",
  "military_status",
  "zip_code",
  "post_code",
  "street_address",
  "state",
  "province",
  "country",
]);

const humanise = (k: string) =>
  k
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^./, (c) => c.toUpperCase());

export interface MappedLead {
  fields: Record<string, string | number>;
  answers: { question: string; answer: string }[];
}

export function mapLead(lead: MetaLead, mapping: Record<string, string> = {}): MappedLead {
  const f: Record<string, string> = {};
  const answers: MappedLead["answers"] = [];
  let first = "",
    last = "";
  for (const d of lead.field_data ?? []) {
    const name = String(d.name ?? "").toLowerCase();
    const value = (d.values ?? [])
      .map((v) => String(v))
      .join(", ")
      .trim()
      .slice(0, 1000);
    if (!name || !value) continue;
    if (NEVER.has(name)) continue;
    const target = mapping[d.name] ?? mapping[name] ?? DEFAULT_MAP[name] ?? "answer";
    if (target === "ignore") continue;
    if (target === "firstName") first = value;
    else if (target === "lastName") last = value;
    else if (target === "answer")
      answers.push({ question: humanise(d.name).slice(0, 200), answer: value });
    else f[target] = value;
  }
  if (!f.fullName && (first || last)) f.fullName = `${first} ${last}`.trim();
  return { fields: f, answers };
}

// ---- processing -----------------------------------------------------------------------------------------------------------------------

export async function handleMetaEvent(
  db: Db,
  e: EventRow,
  payload: Record<string, unknown>,
): Promise<HandlerResult> {
  const cfg = await getConfig(db, e.workspaceId, "meta");
  const ctx = await buildContext(db, e.workspaceId, "meta");
  if (!ctx.connectorId || !ctx.credentials.access_token) throw new Error("Meta is not set up");
  const lead =
    (payload.lead as MetaLead | undefined) ??
    (await fetchLead(ctx, String(payload.leadgen_id ?? e.externalId)));
  lead.form_id ??= asString(payload.form_id);
  return processLead(db, e, lead, cfg);
}

export async function processLead(
  db: Db,
  e: EventRow,
  lead: MetaLead,
  cfg: MetaConfig,
): Promise<HandlerResult> {
  const formId = lead.form_id;
  const form = (formId && cfg.forms[formId]) || undefined;
  const { fields, answers } = mapLead(lead, form?.mapping);
  if (!fields.email && !fields.phone)
    throw new PermanentError(
      "The lead has no email or phone. Map a form question to Email or Phone in Capture settings, then retry.",
    );
  const jobId = form?.jobId ?? cfg.defaultJobId ?? null;
  const poolId = jobId ? null : (form?.poolId ?? cfg.defaultPoolId ?? null);
  const campaign =
    form?.campaign ?? safeCampaign(lead.campaign_name) ?? safeCampaign(lead.campaign_id);
  const referrer = [
    `meta:${lead.platform ?? "fb"}`,
    lead.ad_id && `ad:${lead.ad_id}`,
    lead.adset_id && `adset:${lead.adset_id}`,
  ]
    .filter(Boolean)
    .join(":")
    .slice(0, 200);
  const num = (v: unknown) =>
    v === undefined ? undefined : /^\d+(\.\d+)?$/.test(String(v)) ? Number(v) : undefined;
  const r = await submitCaptured({
    workspaceId: e.workspaceId,
    channel: "meta",
    externalId: e.externalId,
    jobId,
    poolId,
    fields: {
      fullName: asString(fields.fullName, 120),
      email: asString(fields.email, 200),
      phone: asString(fields.phone, 30),
      city: asString(fields.city, 80),
      linkedin: asString(fields.linkedin, 300),
      currentCompany: asString(fields.currentCompany, 120),
      currentTitle: asString(fields.currentTitle, 120),
      experienceYears: num(fields.experienceYears),
      noticePeriodDays: num(fields.noticePeriodDays),
      currentCtc: num(fields.currentCtc),
      expectedCtc: num(fields.expectedCtc),
    },
    answers: answers.length ? answers : undefined,
    campaign,
    referrer,
    consentChannel: "meta_lead_ad",
    consentVersion: "meta-lead-form-v1",
  });
  if (!r.ok) throw new PermanentError(r.error);
  return {
    status: r.duplicate ? "duplicate" : "done",
    candidateId: r.candidateId,
    jobId,
    result: {
      application_id: r.applicationId,
      form_id: formId ?? null,
      ad_id: lead.ad_id ?? null,
      adset_id: lead.adset_id ?? null,
      campaign_id: lead.campaign_id ?? null,
      campaign,
      platform: lead.platform ?? null,
      organic: lead.is_organic ?? false,
      reason: r.reason,
    },
  };
}

// ---- backfill, subscribe, forms, health --------------------------------------------------------------------------------------------

export async function listForms(ctx: ConnectorContext, pageId: string) {
  const res = await ctx.fetch(
    `${META_API}/${encodeURIComponent(pageId)}/leadgen_forms?fields=id,name,status&limit=100`,
    { headers: authHeaders(ctx) },
    { action: "list_forms" },
  );
  if (res.status >= 400)
    throw new Error(`Meta answered HTTP ${res.status} when listing lead forms`);
  const b = (await res.json()) as any;
  return (b.data ?? []).map((f: any) => ({
    id: String(f.id),
    name: String(f.name ?? ""),
    status: String(f.status ?? ""),
  }));
}

export async function subscribePage(ctx: ConnectorContext, pageId: string) {
  const res = await ctx.fetch(
    `${META_API}/${encodeURIComponent(pageId)}/subscribed_apps`,
    {
      method: "POST",
      headers: { ...authHeaders(ctx), "content-type": "application/x-www-form-urlencoded" },
      body: "subscribed_fields=leadgen",
    },
    { action: "subscribe_page" },
  );
  if (res.status >= 400)
    throw new Error(
      `Meta refused the subscription (HTTP ${res.status}). Check pages_manage_metadata and that you are an admin of the page.`,
    );
  return ((await res.json()) as any).success === true;
}

export interface BackfillResult {
  forms: number;
  fetched: number;
  recorded: number;
  duplicates: number;
  /** events that had run out of tries and got a fresh start with the lead the backfill holds */
  revived: number;
  since: string;
  dry_run?: boolean;
  skipped_reason?: string;
}

/** Pull leads per form since a time. Leads the webhook already delivered are recognised by their id and skipped. */
export async function backfillLeads(
  db: Db,
  workspaceId: string,
  opts: { since?: Date; formId?: string; dryRun?: boolean; now?: Date; dispatch?: boolean } = {},
): Promise<BackfillResult> {
  const now = opts.now ?? new Date();
  if (!(await channelGate(db, workspaceId, "meta")).open)
    return {
      forms: 0,
      fetched: 0,
      recorded: 0,
      duplicates: 0,
      revived: 0,
      since: (opts.since ?? now).toISOString(),
      skipped_reason: "Meta capture is switched off",
    };
  const cfg = await getConfig(db, workspaceId, "meta");
  const ctx = await buildContext(db, workspaceId, "meta");
  if (!ctx.connectorId || !ctx.credentials.access_token) throw new Error("Meta is not set up");
  const state = await getState(db, workspaceId, "meta");
  const since =
    opts.since ??
    (asString(state.lastBackfillAt)
      ? new Date(new Date(String(state.lastBackfillAt)).getTime() - 3_600_000)
      : new Date(now.getTime() - 48 * 3_600_000));
  let formIds = opts.formId ? [opts.formId] : Object.keys(cfg.forms);
  if (!formIds.length && ctx.config.pageId)
    formIds = (await listForms(ctx, String(ctx.config.pageId))).map((f: { id: string }) => f.id);
  const out: BackfillResult = {
    forms: formIds.length,
    fetched: 0,
    recorded: 0,
    duplicates: 0,
    revived: 0,
    since: since.toISOString(),
    ...(opts.dryRun ? { dry_run: true } : {}),
  };
  const ts = Math.floor(since.getTime() / 1000);
  for (const formId of formIds) {
    let url: string | null =
      `${META_API}/${encodeURIComponent(formId)}/leads?fields=${LEAD_FIELDS}&limit=100&filtering=${encodeURIComponent(JSON.stringify([{ field: "time_created", operator: "GREATER_THAN", value: ts }]))}`;
    for (let page = 0; url && page < 50; page++) {
      const res = await ctx.fetch(url, { headers: authHeaders(ctx) }, { action: "backfill_leads" });
      if (res.status >= 400)
        throw new Error(`Meta answered HTTP ${res.status} when pulling leads for form ${formId}`);
      const b = (await res.json()) as any;
      for (const lead of (b.data ?? []) as MetaLead[]) {
        out.fetched++;
        if (opts.dryRun) continue;
        const rec = await recordEvent(db, {
          workspaceId,
          channel: "meta",
          kind: "lead",
          externalId: String(lead.id),
          occurredAt: lead.created_time ? new Date(lead.created_time) : null,
          payload: { leadgen_id: lead.id, form_id: formId, lead, via: "backfill" },
        });
        if (rec.fresh) {
          out.recorded++;
          if (opts.dispatch !== false) await dispatchEvent(db, rec.id);
        } else {
          out.duplicates++;
          if (
            rec.status === "dead" &&
            (await reviveExhausted(db, rec.id, {
              leadgen_id: lead.id,
              form_id: formId,
              lead,
              via: "backfill",
            }))
          ) {
            out.revived++;
            if (opts.dispatch !== false) await dispatchEvent(db, rec.id);
          }
        }
      }
      const next: string | undefined = b.paging?.next;
      url = next && new URL(next).host === "graph.facebook.com" ? next : null;
    }
  }
  if (!opts.dryRun)
    await patchState(db, workspaceId, "meta", { lastBackfillAt: now.toISOString() });
  return out;
}

export interface MetaHealth extends TestResult {
  status: "ok" | "warning" | "error";
  checks: { name: string; ok: boolean; note: string }[];
}

/** Token valid, page subscribed to leadgen, and (when ads are marked live) leads are still arriving. */
export async function metaHealth(
  db: Db,
  workspaceId: string,
  now = new Date(),
  alert = true,
): Promise<MetaHealth> {
  const ctx = await buildContext(db, workspaceId, "meta");
  const cfg = await getConfig(db, workspaceId, "meta");
  const checks: MetaHealth["checks"] = [];
  if (!ctx.credentials.access_token) {
    return { ok: false, status: "error", message: "Not set up: add the page access token", checks };
  }
  const me = await ctx.fetch(
    `${META_API}/me?fields=id,name`,
    { headers: authHeaders(ctx) },
    { action: "health" },
  );
  checks.push({
    name: "Token",
    ok: me.status < 400,
    note: me.status < 400 ? "Valid" : `Meta answered HTTP ${me.status}. Reconnect the page.`,
  });
  const pageId = asString(ctx.config.pageId);
  if (me.status < 400 && pageId) {
    const sub = await ctx.fetch(
      `${META_API}/${encodeURIComponent(pageId)}/subscribed_apps`,
      { headers: authHeaders(ctx) },
      { action: "health_subscription" },
    );
    let subscribed = false;
    if (sub.status < 400)
      subscribed = (((await sub.json()) as any).data ?? []).some((a: any) =>
        (a.subscribed_fields ?? []).includes("leadgen"),
      );
    checks.push({
      name: "Webhook subscription",
      ok: subscribed,
      note: subscribed
        ? "Page is subscribed to leadgen"
        : "Page is not subscribed to leadgen. Use Subscribe page.",
    });
  } else if (!pageId)
    checks.push({ name: "Page", ok: false, note: "Set the page id in the connector settings" });
  if (cfg.adsLive) {
    const row = await channelRow(db, workspaceId, "meta");
    const last = row?.lastEventAt;
    const hours = last ? (now.getTime() - last.getTime()) / 3_600_000 : Infinity;
    const quiet = hours > cfg.noLeadAlertHours;
    checks.push({
      name: "Leads arriving",
      ok: !quiet,
      note: quiet
        ? `No lead for ${Number.isFinite(hours) ? Math.round(hours) + " hours" : "a long time"} while ads are marked live`
        : "Leads are arriving",
    });
    if (quiet && alert) {
      const st = await getState(db, workspaceId, "meta");
      const lastAlert = asString(st.noLeadAlertAt) ? new Date(String(st.noLeadAlertAt)) : null;
      if (!lastAlert || now.getTime() - lastAlert.getTime() > 24 * 3_600_000) {
        await patchState(db, workspaceId, "meta", { noLeadAlertAt: now.toISOString() });
        await emit(db, workspaceId, "capture.channel_unhealthy", {
          channel: "meta",
          reason: "no_leads",
        }).catch(() => undefined);
        await sendOpsAlert(
          "capture",
          `No Meta lead for over ${cfg.noLeadAlertHours} hours while ads are marked live. Check the ads, the webhook and the page subscription.`,
          { db, workspaceId },
        );
      }
    }
  }
  const bad = checks.filter((c) => !c.ok);
  const tokenBad = checks.find((c) => c.name === "Token" && !c.ok);
  return {
    ok: !bad.length,
    status: tokenBad ? "error" : bad.length ? "warning" : "ok",
    message: bad.length ? bad.map((b) => b.note).join(" ") : "Meta Lead Ads is healthy.",
    account: asString(ctx.config.pageId),
    checks,
  };
}

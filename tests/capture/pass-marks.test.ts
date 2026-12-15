/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Phase 5 part B pass marks (docs/CHANGELOG.md):
 *   1. a Meta lead becomes a scored candidate with source and campaign in under 2 minutes
 *   2. zero lost leads in a 24 hour webhook replay test (and zero duplicate candidates)
 * Every provider is a stub; time is logical (events carry hours, the worker sweeps run with a shifted clock).
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { approvedRubric } from "../helpers/screening-kit";
import {
  applicationAttribution,
  applicationScores,
  applications,
  candidates,
  captureEvents,
} from "../../src/server/db/schema";
import { backfillLeads, receiveMetaWebhook } from "../../src/server/capture/meta";
import { dueEvents } from "../../src/server/capture/ledger";
import { unparkOpenChannels } from "../../src/server/capture/gate";
import { processEvent } from "../../src/server/capture/process";
import { dashboard } from "../../src/server/capture/health";
import { pollMailbox, setMailboxAdapter } from "../../src/server/capture/mailbox/ingest";
import { setConfig } from "../../src/server/capture/settings";
import { handleCaptureHook } from "../../src/server/capture/http";
import { setMediaFetcher } from "../../src/server/capture/whatsapp";
import { setAutoScore } from "../../src/server/screening/blind";
import { setEnabled } from "../../src/server/connectors/instance";
import type {
  MailAttachment,
  MailMessage,
  MailboxAdapter,
} from "../../src/server/capture/mailbox/types";
import {
  enableConnector,
  fx,
  installFetch,
  phoneOf,
  promptSent,
  ready,
  RESUME,
  sign,
  type Ready,
} from "./_kit";

const t = setupTestDb("capture");
let R: Ready;
afterEach(() => {
  setMailboxAdapter(null);
  setMediaFetcher(null);
  vi.unstubAllGlobals();
});

function prng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
const webhookRaw = (formId: string, leadId: string, createdSec: number) => {
  const b = fx("meta-webhook.json");
  b.entry[0].changes[0].value = {
    ...b.entry[0].changes[0].value,
    leadgen_id: leadId,
    form_id: formId,
    created_time: createdSec,
  };
  return JSON.stringify(b);
};
const deliver = (raw: string, sig = sign(raw)) =>
  receiveMetaWebhook(t.db, t.workspaceId, raw, new Headers({ "x-hub-signature-256": sig }));

describe("pass mark: a Meta lead becomes a scored candidate in under 2 minutes", () => {
  it("measures webhook received -> candidate saved -> score present, with source and campaign", async () => {
    R = await ready(t);
    await approvedRubric(R.P.admin, R.job.id);
    await setAutoScore(R.P.admin, R.job.id, true);
    process.env.MAGNET_CAPTURE_INLINE = "on";
    process.env.MAGNET_SCREENING_INLINE = "on";
    const timings: number[] = [];
    for (let i = 1; i <= 10; i++) {
      const id = `S${i}`;
      installFetch([
        {
          test: new RegExp(`graph\\.facebook\\.com/v21\\.0/${id}\\?`),
          respond: () => ({
            ...fx("meta-lead.json"),
            id,
            field_data: [
              { name: "full_name", values: [`Speed Person ${"ABCDEFGHIJ"[i - 1]}`] },
              { name: "email", values: [`speed.person${i}@example.test`] },
              {
                name: "phone_number",
                values: [phoneOf(`speed.person${i}@example.test`).replace(/\s/g, "")],
              },
              { name: "job_title", values: ["Senior Backend Engineer"] },
              { name: "company_name", values: ["Acme Events"] },
            ],
          }),
        },
      ]);
      const raw = webhookRaw(R.formId, id, Math.floor(Date.now() / 1000));
      const t0 = performance.now();
      const res = await deliver(raw);
      expect(res.status).toBe(200);
      let score: string | null = null;
      for (let k = 0; k < 400 && score === null; k++) {
        const [ev] = await t.db
          .select()
          .from(captureEvents)
          .where(eq(captureEvents.externalId, id));
        const appId = (ev?.result as any)?.application_id;
        if (appId) {
          const [a] = await t.db
            .select({ s: applications.matchScore })
            .from(applications)
            .where(eq(applications.id, appId));
          score = a?.s ?? null;
        }
        if (score === null) await new Promise((r) => setTimeout(r, 25));
      }
      timings.push(Math.round(performance.now() - t0));
      expect(score, `lead ${id} was not scored`).not.toBeNull();
      const [ev] = await t.db.select().from(captureEvents).where(eq(captureEvents.externalId, id));
      const [att] = await t.db
        .select()
        .from(applicationAttribution)
        .where(eq(applicationAttribution.applicationId, (ev.result as any).application_id));
      expect(att).toMatchObject({ sourceKey: "meta_lead_ads", campaign: "Oct-2026-Backend-India" });
      const scores = await t.db
        .select()
        .from(applicationScores)
        .where(eq(applicationScores.applicationId, (ev.result as any).application_id));
      expect(scores.length).toBeGreaterThan(0);
    }
    timings.sort((a, b) => a - b);
    const p50 = timings[Math.floor(timings.length / 2)];
    console.log(
      `MEASURED meta lead -> scored candidate: median ${p50} ms, slowest ${timings[timings.length - 1]} ms, n=${timings.length} (limit 120000 ms)`,
    );
    expect(timings[timings.length - 1]).toBeLessThan(120_000);
    process.env.MAGNET_SCREENING_INLINE = "off";
  });
});

describe("pass mark: zero lost leads in a 24 hour webhook replay", () => {
  it("duplicates, out of order, retries, a server outage, a token outage, a switched-off connector, forged calls, then backfill: every lead is one candidate", async () => {
    // fresh workspace state for this scenario
    const rnd = prng(20261020);
    const HOUR = 3600_000;
    const base = Date.now() - 24 * HOUR; // logical start of the day
    const formA = "7000000000001";
    const formB = "7000000000002";
    const R2 = await ready(t); // new job + Meta connected again (the file's earlier test used the same database)
    await (
      await import("../../src/server/capture/settings")
    ).setConfig(t.db, t.workspaceId, "meta", {
      defaultJobId: R2.job.id,
      forms: {
        [formA]: { name: "A", jobId: R2.job.id, mapping: {} },
        [formB]: { name: "B", jobId: R2.job.id, mapping: {} },
      },
    });
    process.env.MAGNET_CAPTURE_INLINE = "off";

    const before = (await t.db.select({ n: sql<number>`count(*)::int` }).from(candidates))[0].n;

    // ---- the day on Meta's side: 240 people, 24 of them fill a second form with another spelling of the same email ----
    interface Lead {
      id: string;
      person: number;
      form: string;
      hour: number;
      email: string;
      name: string;
      phone: string;
    }
    const people = Array.from({ length: 240 }, (_, i) => ({
      i,
      name: `Replay Person ${i}`,
      email: `replay.person${i}@example.test`,
      phone: phoneOf(`replay.person${i}@example.test`).replace(/\s/g, ""),
    }));
    const leads: Lead[] = people.map((p) => ({
      id: `R${p.i}`,
      person: p.i,
      form: p.i % 2 ? formA : formB,
      hour: Math.floor((p.i / 240) * 24),
      email: p.email,
      name: p.name,
      phone: p.phone,
    }));
    // second submissions: people whose first lead falls in the outage window, so both arrive together by backfill (a race for the person lock)
    const outage = (h: number) => h >= 6 && h < 9;
    const dupPeople = people.filter((p) => outage(leads[p.i].hour)).slice(0, 24);
    for (const p of dupPeople)
      leads.push({
        id: `R${p.i}b`,
        person: p.i,
        form: p.i % 2 ? formB : formA,
        hour: leads[p.i].hour,
        email: p.email.toUpperCase(),
        name: p.name,
        phone: p.phone,
      });
    expect(dupPeople.length).toBe(24);
    const truth = new Map(leads.map((l) => [l.id, l]));
    const leadBody = (l: Lead): Record<string, unknown> => ({
      ...(fx("meta-lead.json") as Record<string, unknown>),
      id: l.id,
      form_id: l.form,
      created_time: new Date(base + l.hour * HOUR).toISOString(),
      campaign_name: l.form === formA ? "Oct Backend A" : "Oct Backend B",
      field_data: [
        { name: "full_name", values: [l.name] },
        { name: "email", values: [l.email] },
        { name: "phone_number", values: [l.phone] },
      ],
    });

    // ---- Meta's API: flaky on first fetch (500/429), down for a token outage window ----
    let tokenOutage = false;
    const seen = new Map<string, number>();
    const stats = { fetch500: 0, fetch429: 0, fetch401: 0 };
    installFetch([
      {
        test: /graph\.facebook\.com\/v21\.0\/(R\d+b?)\?/,
        respond: (_u, _i, m) => {
          const id = m[1];
          if (tokenOutage) return (stats.fetch401++, new Response("{}", { status: 401 }));
          const n = (seen.get(id) ?? 0) + 1;
          seen.set(id, n);
          const k = Number(id.replace(/\D/g, "")) % 20;
          if (n === 1 && k < 3) return (stats.fetch500++, new Response("{}", { status: 500 }));
          if (n === 1 && k === 3) return (stats.fetch429++, new Response("{}", { status: 429 }));
          return leadBody(truth.get(id)!);
        },
      },
      {
        test: /graph\.facebook\.com\/v21\.0\/(\d+)\/leads/,
        respond: (u, _i, m) => {
          const form = m[1];
          const all = [...truth.values()].filter((l) => l.form === form).map(leadBody);
          const start = Number(u.searchParams.get("after") ?? 0);
          const page = all.slice(start, start + 50);
          const next =
            start + 50 < all.length
              ? `https://graph.facebook.com/v21.0/${form}/leads?after=${start + 50}`
              : undefined;
          return { data: page, paging: next ? { next } : {} };
        },
      },
    ]);

    // ---- deliveries: duplicates, jitter (out of order), forged ones, an outage, a switched-off connector ----
    interface Delivery {
      at: number;
      lead: Lead;
      forged?: boolean;
    }
    const deliveries: Delivery[] = [];
    for (const l of leads) {
      const times = 1 + (rnd() < 0.12 ? 1 + Math.floor(rnd() * 2) : 0); // 12% are delivered 2 or 3 times
      for (let k = 0; k < times; k++)
        deliveries.push({ at: l.hour + rnd() * 1.0 + (k ? rnd() * 2 : 0), lead: l });
    }
    for (let k = 0; k < 12; k++)
      deliveries.push({
        at: rnd() * 24,
        lead: leads[Math.floor(rnd() * leads.length)],
        forged: true,
      });
    deliveries.sort((a, b) => a.at - b.at);

    // the worker takes what is due at the logical time; failed events wait their back-off in logical time too
    const worker = async (width: number) => {
      for (let round = 0; round < 4; round++) {
        await unparkOpenChannels(t.db); // what the sweep job does first: events parked while a switch was off run again once it is on
        const due = await dueEvents(t.db, new Date(), 500);
        if (!due.length) return;
        for (let i = 0; i < due.length; i += width)
          await Promise.all(due.slice(i, i + width).map((e) => processEvent(t.db, e.id)));
      }
    };

    let dropped = 0;
    let refused503 = 0;
    let forgedRejected = 0;
    const retryLater: Delivery[] = [];
    vi.useFakeTimers({ toFake: ["Date"] });
    for (let step = 0; step < 24 * 4; step++) {
      const h = Math.floor(step / 4);
      vi.setSystemTime(base + step * 15 * 60_000);
      if (step === 14 * 4)
        await setEnabled(t.db, t.workspaceId, "meta", false, { userId: null, label: "test" }); // someone switched the connector off
      if (step === 16 * 4) await enableOk();
      tokenOutage = h >= 10 && h < 13; // the page token was refused for three hours (longer than the retry schedule)
      const from = step / 4;
      const slot = deliveries
        .filter((d) => d.at >= from && d.at < from + 0.25)
        .concat(step === 17 * 4 ? retryLater : []);
      for (const d of slot) {
        const raw = webhookRaw(
          d.lead.form,
          d.lead.id,
          Math.floor((base + d.lead.hour * HOUR) / 1000),
        );
        if (d.forged) {
          const r = await deliver(raw, "sha256=" + "ab".repeat(32));
          expect(r.status).toBe(401);
          forgedRejected++;
          continue;
        }
        if (outage(h)) {
          dropped++; // the server was down: Meta's request never arrived
          continue;
        }
        const r = await deliver(raw);
        if (r.status === 503) {
          refused503++;
          retryLater.push(d); // Meta retries later
        } else expect(r.status).toBe(200);
      }
      await worker(6);
    }

    // ---- the backfill after the downtime, then the worker until the day is settled ----
    tokenOutage = false;
    vi.setSystemTime(base + 24 * HOUR);
    const bf = await backfillLeads(t.db, t.workspaceId, {
      since: new Date(base - HOUR),
      now: new Date(),
      dispatch: true,
    });
    expect(bf.fetched).toBeGreaterThanOrEqual(truth.size);
    for (let i = 0; i < 6; i++) {
      vi.setSystemTime(base + 24 * HOUR + (i + 1) * 20 * 60_000);
      await worker(8);
    }
    vi.useRealTimers();

    // ---- the pass mark ----
    const evs = await t.db
      .select()
      .from(captureEvents)
      .where(
        and(
          eq(captureEvents.channel, "meta"),
          inArray(captureEvents.externalId, [...truth.keys()]),
        ),
      );
    const byId = new Map(evs.map((e) => [e.externalId, e]));
    const lost = [...truth.keys()].filter((id) => !byId.has(id));
    const unsettled = evs.filter((e) => !["done", "duplicate"].includes(e.status));
    const noCandidate = evs.filter((e) => !e.candidateId);
    const after = (await t.db.select({ n: sql<number>`count(*)::int` }).from(candidates))[0].n;
    const distinctCandidates = new Set(evs.map((e) => e.candidateId)).size;
    const apps = await t.db
      .select({ n: sql<number>`count(*)::int` })
      .from(applications)
      .where(eq(applications.jobId, R2.job.id));
    console.log(
      `MEASURED 24h replay: ${leads.length} leads from ${people.length} people; ${deliveries.length - 12} webhook deliveries (${deliveries.length - 12 - leads.length} duplicates), ${forgedRejected} forged rejected, ${dropped} dropped in the outage, ${refused503} refused while switched off, API faults 500:${stats.fetch500} 429:${stats.fetch429} 401:${stats.fetch401}; backfill fetched ${bf.fetched}, recorded ${bf.recorded}, already had ${bf.duplicates}, revived ${bf.revived}; lost leads ${lost.length}; unsettled ${unsettled.length}; candidates created ${after - before} for ${people.length} people`,
    );
    expect(dropped).toBeGreaterThan(20);
    expect(refused503).toBeGreaterThan(3);
    expect(stats.fetch500 + stats.fetch429 + stats.fetch401).toBeGreaterThan(10);
    expect(bf.revived).toBeGreaterThan(0); // the token outage outlasted the retries: the backfill gave those events a fresh start
    expect(lost).toEqual([]); // zero lost leads
    expect(unsettled).toEqual([]);
    expect(noCandidate).toEqual([]);
    expect(distinctCandidates).toBe(people.length); // zero duplicate candidates
    expect(after - before).toBe(people.length);
    expect(apps[0].n).toBe(people.length); // one application per person on the job
    // every event is a single ledger row even though deliveries repeated
    expect(evs).toHaveLength(truth.size);
    // forged calls left nothing behind
    expect(
      await t.db.select().from(captureEvents).where(eq(captureEvents.channel, "meta")),
    ).toHaveLength(
      truth.size +
        (
          await t.db
            .select()
            .from(captureEvents)
            .where(
              and(eq(captureEvents.channel, "meta"), sql`${captureEvents.externalId} like 'S%'`),
            )
        ).length,
    );
    // source and campaign on every application
    const attr = await t.db
      .select()
      .from(applicationAttribution)
      .where(eq(applicationAttribution.sourceKey, "meta_lead_ads"));
    expect(
      attr.filter((a) => a.campaign === "Oct-Backend-A" || a.campaign === "Oct-Backend-B").length,
    ).toBeGreaterThanOrEqual(people.length);
    const d: any = await dashboard(R2.P.recruiter);
    expect(d.lost_lead_guard).toMatchObject({ ok: true, overdue: 0, dead: 0 });
  }, 280_000);

  it("the same day on the other channels: mail and WhatsApp with duplicates, an outage and a catch-up lose nobody", async () => {
    const R3 = await ready(t, { meta: false });
    await setConfig(t.db, t.workspaceId, "mailbox", {
      provider: "microsoft",
      mailbox: "jobs@careers.example.test",
      aliasPrefix: "jobs",
      aliasDomain: "careers.example.test",
      defaultJobId: R3.job.id,
      maxPerSenderPerHour: 50,
      maxPerHour: 5000, // 70 people write in the same logical hour of this replay
      maxPerDomainPerHour: 500,
    });
    const rnd = prng(7);
    const HOUR = 3600_000;
    const base = Date.now() - 24 * HOUR;
    const before = (await t.db.select({ n: sql<number>`count(*)::int` }).from(candidates))[0].n;

    // 40 applicants by mail (6 send twice in one thread, 4 messages are auto replies), 30 by WhatsApp (each delivered twice)
    const mails: (MailMessage & { atts: { att: MailAttachment; bytes: Buffer }[] })[] = [];
    for (let i = 0; i < 40; i++) {
      const email = `mail.person${i}@example.test`;
      const mk = (id: string, extra: Partial<MailMessage> = {}, withFile = true) => {
        const bytes = RESUME(`Mail Person ${i}`, email);
        const att: MailAttachment = {
          id: `a${id}`,
          name: `Mail_Person_${i}_CV.txt`,
          contentType: "text/plain",
          size: bytes.length,
          inline: false,
        };
        return {
          id,
          messageId: `<${id}@mail.example.test>`,
          threadId: `th${i}`,
          receivedAt: new Date(base + (i / 40) * 24 * HOUR),
          subject: "Application",
          from: { name: `Mail Person ${i}`, email },
          to: [{ email: "jobs@careers.example.test" }],
          cc: [],
          headers: {},
          bodyText: "Please find my CV.",
          attachments: withFile ? [att] : [],
          atts: withFile ? [{ att, bytes }] : [],
          ...extra,
        } as never;
      };
      mails.push(mk(`m${i}`));
      if (i < 6)
        mails.push(
          mk(
            `m${i}r`,
            {
              receivedAt: new Date(base + (i / 40) * 24 * HOUR + 600_000),
              bodyText: "Following up.",
            },
            false,
          ),
        );
      if (i < 4)
        mails.push({
          ...(mk(`auto${i}`) as object),
          from: { email: `ooo${i}@example.test` },
          headers: { "auto-submitted": "auto-replied" },
          subject: "Automatic reply",
        } as never);
    }
    let online = true;
    const marks: Record<string, string> = {};
    const adapter: MailboxAdapter = {
      provider: "microsoft",
      address: "jobs@careers.example.test",
      async list(since) {
        if (!online) throw new Error("Microsoft answered HTTP 503 when listing mail");
        return mails
          .filter((m) => m.receivedAt >= since)
          .map((m) => ({
            id: m.id,
            messageId: m.messageId,
            threadId: m.threadId,
            receivedAt: m.receivedAt,
          }));
      },
      async get(id) {
        return mails.find((m) => m.id === id) ?? null;
      },
      async attachment(mid, aid) {
        return new Uint8Array(
          mails.find((m) => m.id === mid)!.atts.find((a) => a.att.id === aid)!.bytes,
        );
      },
      async mark(id, o) {
        marks[id] = o;
      },
      async health() {
        return { ok: true, message: "ok" };
      },
    };
    setMailboxAdapter(adapter);
    process.env.MAGNET_CAPTURE_INLINE = "on";
    // the poll runs every 2 minutes: six hours of the day it fails (provider outage), then it catches up from its cursor
    let polls = 0,
      failedPolls = 0;
    for (let h = 0; h < 24; h++) {
      online = !(h >= 8 && h < 14);
      try {
        await pollMailbox(t.db, t.workspaceId, { now: new Date(base + h * HOUR) });
        polls++;
      } catch {
        failedPolls++;
      }
    }
    await pollMailbox(t.db, t.workspaceId);
    await pollMailbox(t.db, t.workspaceId); // a repeat poll must change nothing
    expect(failedPolls).toBe(6);

    // WhatsApp: 30 CVs, every message delivered twice, shuffled; the media host fails once for a third of them
    await enableConnector(t, "gupshup", {
      config: { appName: "MagnetApp" },
      credentials: {
        api_key: "gs-key-0123456789",
        inbound_token: "inbound-token-for-tests-0123456789",
      },
    });
    await setConfig(t.db, t.workspaceId, "whatsapp", { defaultJobId: R3.job.id, keyword: "CV" });
    const flaky = new Set<string>();
    setMediaFetcher(async (url) => {
      const i = Number(/abc(\d+)/.exec(url)![1]);
      if (i % 3 === 0 && !flaky.has(url)) {
        flaky.add(url);
        return { status: 503, bytes: new Uint8Array() };
      }
      return {
        status: 200,
        bytes: new Uint8Array(RESUME(`Wa Person ${i}`, `wa.person${i}@example.test`)),
      };
    });
    const wa = (i: number) => {
      const b = fx("gupshup-file.json");
      b.payload.id = `WA${i}`;
      b.payload.source = `9198765${String(10000 + i)}`;
      b.payload.sender = { phone: b.payload.source, name: `Wa Person ${i}` };
      b.payload.payload.url = `https://filemanager.gupshup.io/fm/wamedia/MagnetApp/abc${i}`;
      b.payload.payload.name = `Wa_Person_${i}_CV.txt`;
      b.payload.payload.caption = "";
      return b;
    };
    for (let i = 0; i < 30; i++) await promptSent(t, `9198765${String(10000 + i)}`);
    const batch = Array.from({ length: 30 }, (_, i) => i)
      .flatMap((i) => [i, i])
      .sort(() => rnd() - 0.5);
    for (const i of batch)
      expect(
        (
          await handleCaptureHook(
            new Request(
              "http://localhost/api/hooks/capture/whatsapp?token=inbound-token-for-tests-0123456789",
              { method: "POST", body: JSON.stringify(wa(i)) },
            ),
            "whatsapp",
          )
        ).status,
      ).toBe(200);
    // the worker: retries are due a few hours later
    const now = new Date(Date.now() + 5 * HOUR);
    for (let r = 0; r < 4; r++) {
      await unparkOpenChannels(t.db);
      for (const e of await dueEvents(t.db, now, 500)) await processEvent(t.db, e.id);
    }

    const mailEvs = await t.db
      .select()
      .from(captureEvents)
      .where(eq(captureEvents.channel, "mailbox"));
    const waEvs = await t.db
      .select()
      .from(captureEvents)
      .where(eq(captureEvents.channel, "whatsapp"));
    expect(mailEvs).toHaveLength(mails.length); // every message is one ledger row, however often it was listed
    expect(mailEvs.filter((e) => e.status === "skipped")).toHaveLength(4); // the auto replies
    expect(mailEvs.filter((e) => e.status === "duplicate")).toHaveLength(6); // same thread, nothing new
    expect(
      mailEvs.filter((e) => ["received", "processing", "failed", "dead"].includes(e.status)),
    ).toEqual([]);
    expect(waEvs).toHaveLength(30);
    expect(waEvs.filter((e) => e.status === "done")).toHaveLength(30);
    const after = (await t.db.select({ n: sql<number>`count(*)::int` }).from(candidates))[0].n;
    console.log(
      `MEASURED 24h mail and WhatsApp: ${mails.length} messages (${polls} polls ok, ${failedPolls} failed in the outage), 30 WhatsApp CVs sent twice; candidates created ${after - before} for 70 people`,
    );
    expect(after - before).toBe(70); // zero duplicate candidates, zero lost
  }, 280_000);
});

async function enableOk() {
  const prev = (globalThis as any).fetch;
  vi.stubGlobal(
    "fetch",
    async () => new Response(JSON.stringify({ id: "1", name: "Page" }), { status: 200 }),
  );
  await setEnabled(t.db, t.workspaceId, "meta", true, { userId: null, label: "test" });
  vi.stubGlobal("fetch", prev);
}

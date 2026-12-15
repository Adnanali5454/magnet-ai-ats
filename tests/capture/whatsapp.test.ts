/* eslint-disable @typescript-eslint/no-explicit-any */
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { applications, captureDrafts, captureEvents } from "../../src/server/db/schema";
import { handleCaptureHook } from "../../src/server/capture/http";
import { parseGupshup, setMediaFetcher } from "../../src/server/capture/whatsapp";
import { decideDraft, listDrafts } from "../../src/server/capture/drafts";
import { sentCandidateMessages } from "../../src/server/messaging/candidate-message";
import { enableConnector, fx, promptSent, ready, RESUME, type Ready } from "./_kit";

const t = setupTestDb("capture");
let R: Ready;
const TOKEN = "inbound-token-for-tests-0123456789";

beforeAll(async () => {
  R = await ready(t, { meta: false });
  await enableConnector(t, "gupshup", {
    config: { appName: "MagnetApp" },
    credentials: { api_key: "gs-key-0123456789", inbound_token: TOKEN },
  });
});
afterEach(() => setMediaFetcher(null));

const hook = (body: unknown, token: string | null = TOKEN) =>
  handleCaptureHook(
    new Request(`http://localhost/api/hooks/capture/whatsapp${token ? `?token=${token}` : ""}`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
    "whatsapp",
  );
const ev = async (id: string) =>
  (await t.db.select().from(captureEvents).where(eq(captureEvents.externalId, id)))[0];
const file = (id: string, name: string, phone: string, caption = "") => {
  const b = fx("gupshup-file.json");
  b.payload.id = id;
  b.payload.source = phone;
  b.payload.sender = { ...b.payload.sender, phone, name };
  b.payload.payload.name = `${name.replace(" ", "_")}_CV.txt`;
  b.payload.payload.caption = caption;
  return b;
};

describe("Gupshup inbound", () => {
  it("reads files and text, ignores receipts", () => {
    expect(parseGupshup(fx("gupshup-file.json"))).toMatchObject({
      type: "file",
      from: "919876500011",
      media: { name: "Tara_Joshi_CV.txt" },
      text: "CV for JOB-0001",
    });
    expect(parseGupshup(fx("gupshup-text.json"))).toMatchObject({
      type: "text",
      text: "Hi, are you hiring?",
    });
    expect(parseGupshup({ type: "message-event", payload: {} })).toBeNull();
    expect(
      parseGupshup({
        type: "message",
        payload: { id: "x", source: "1", type: "sticker", payload: {} },
      }),
    ).toMatchObject({ type: "other" });
    expect(parseGupshup(null)).toBeNull();
  });
  it("accepts only calls that carry our token", async () => {
    expect((await hook(fx("gupshup-file.json"), "wrong-token-wrong-token-wrong")).status).toBe(401);
    expect((await hook(fx("gupshup-file.json"), null)).status).toBe(401);
    expect(
      await t.db.select().from(captureEvents).where(eq(captureEvents.channel, "whatsapp")),
    ).toHaveLength(0);
    expect((await hook({ type: "message-event" })).status).toBe(200);
  });
  it("turns a CV sent on WhatsApp into an application under the job in the caption, and drafts a thank you", async () => {
    let asked = "";
    await promptSent(t, "919876500011");
    setMediaFetcher(async (url, headers) => {
      asked = url + "|" + headers.apikey;
      return {
        status: 200,
        bytes: new Uint8Array(RESUME("Tara Joshi", "tara.joshi@example.test")),
      };
    });
    const res = await hook(file("W1", "Tara Joshi", "919876500011", "CV for JOB-0001"));
    expect(res.status).toBe(200);
    expect(asked).toContain("filemanager.gupshup.io");
    const e = await ev("W1");
    expect(e.status).toBe("done");
    const [app] = await t.db
      .select()
      .from(applications)
      .where(eq(applications.id, (e.result as any).application_id));
    expect(app.jobId).toBe(R.job.id);
    const drafts = await listDrafts(R.P.recruiter, "draft");
    const d = drafts.find((x) => x.template === "whatsapp_cv_received")!;
    expect(d.channel).toBe("whatsapp");
    expect(d.to).not.toContain("919876500011"); // masked in the list
    expect(d.body).toMatch(/STOP/);
    // nothing was sent on its own
    expect(sentCandidateMessages.filter((m) => m.template.startsWith("whatsapp_"))).toHaveLength(0);
  });
  it("a redelivered message is one application", async () => {
    setMediaFetcher(async () => ({
      status: 200,
      bytes: new Uint8Array(RESUME("Tara Joshi", "tara.joshi@example.test")),
    }));
    await hook(file("W1", "Tara Joshi", "919876500011"));
    expect(
      await t.db.select().from(captureEvents).where(eq(captureEvents.externalId, "W1")),
    ).toHaveLength(1);
  });
  it("a text message gets one drafted consent prompt a day and no reply of its own", async () => {
    const b = fx("gupshup-text.json");
    await hook(b);
    const b2 = fx("gupshup-text.json");
    b2.payload.id = "TXT2";
    await hook(b2);
    expect((await ev(b.payload.id)).status).toBe("skipped");
    const prompts = (await listDrafts(R.P.recruiter, "draft")).filter(
      (d) => d.template === "whatsapp_cv_prompt",
    );
    expect(prompts).toHaveLength(1);
    expect(prompts[0].body).toMatch(/agree that we keep it/);
  });
  it("an expired link is a permanent failure with a plain reason; a media outage is retried; an unreadable file gets a draft", async () => {
    for (const p of ["40", "41", "42", "43", "44"]) await promptSent(t, `9198765000${p}`);
    setMediaFetcher(async () => ({ status: 410, bytes: new Uint8Array() }));
    await hook(file("W2", "Expired Link", "919876500040"));
    const e2 = await ev("W2");
    expect(e2.status).toBe("dead");
    expect(e2.lastError).toMatch(/expired/);
    setMediaFetcher(async () => ({ status: 503, bytes: new Uint8Array() }));
    await hook(file("W3", "Outage Person", "919876500041"));
    expect((await ev("W3")).status).toBe("failed");
    setMediaFetcher(async () => ({
      status: 200,
      bytes: new Uint8Array(Buffer.concat([Buffer.from("MZ"), Buffer.alloc(300, 1)])),
    }));
    await hook(file("W4", "Bad File", "919876500042"));
    const e4 = await ev("W4");
    expect(e4.status).toBe("skipped");
    expect(
      (await listDrafts(R.P.recruiter, "draft")).some(
        (d) => d.template === "whatsapp_cv_unreadable",
      ),
    ).toBe(true);
  });
  it("refuses to download from a host that is not Gupshup's, and from private addresses", async () => {
    const b = file("W5", "Evil Host", "919876500043");
    b.payload.payload.url = "https://evil.example.test/cv.pdf";
    await hook(b);
    expect((await ev("W5")).status).toBe("dead");
    const c = file("W6", "Local Host", "919876500044");
    c.payload.payload.url = "https://127.0.0.1/cv.pdf";
    await hook(c);
    expect((await ev("W6")).status).toBe("dead");
  });
});

describe("drafts need a person", () => {
  it("approve sends through the message provider and records it; discard keeps the record; a second decision is refused", async () => {
    const [d, d2] = await listDrafts(R.P.recruiter, "draft");
    expect(await decideDraft(R.P.recruiter, d.id, "approve", true)).toMatchObject({
      dry_run: true,
    });
    const r = await decideDraft(R.P.recruiter, d.id, "approve");
    expect(["sent", "approved"]).toContain(r.status);
    expect(sentCandidateMessages.at(-1)!.channel).toBe(d.channel);
    expect(sentCandidateMessages.at(-1)!.to).toMatch(/^\+?91\d{10}$/);
    await expect(decideDraft(R.P.recruiter, d.id, "approve")).rejects.toThrow(/already/);
    expect((await decideDraft(R.P.recruiter, d2.id, "discard")).status).toBe("discarded");
    await expect(decideDraft(R.P.viewer, d2.id, "approve")).rejects.toThrow();
    const rows = await t.db.select().from(captureDrafts).where(eq(captureDrafts.id, d.id));
    expect(rows[0].toEnc).not.toContain("919876");
    expect(rows[0].decidedBy).toBe(R.P.recruiter.userId);
  });
});

vi.stubEnv("MAGNET_CAPTURE_INLINE", "on");

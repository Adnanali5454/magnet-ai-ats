import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import {
  createSource,
  listInboundLog,
  receive,
  replayLogged,
  applyMapper,
} from "../../src/server/webhooks/inbound";
import {
  createSubscription,
  emit,
  listDeliveries,
  processOutbox,
  redeliver,
  BACKOFF_SECONDS,
  WebhookError,
  MAX_ATTEMPTS,
} from "../../src/server/webhooks/outbound";
import { hmacHex, verifyStandardWebhook } from "../../src/server/webhooks/signing";
import { assertSafeUrl, blockedReason } from "../../src/server/webhooks/ssrf";
import { webhookDeliveriesOut, webhookSubscriptions } from "../../src/server/db/schema";
import { decryptText } from "../../src/server/security/crypto";
import { handleInboundRequest } from "../../src/server/webhooks/http";

const t = setupTestDb("integrations");
const actor = { userId: null, label: "test" };
/**
 * A clock for processOutbox that is safely after every row just written. New rows get next_attempt_at from the database clock
 * (microseconds), while a JS Date is truncated to the millisecond: `new Date()` taken in the same millisecond as the insert compares as
 * earlier than the row, so the row was "not due yet" and the test failed now and then. One second ahead removes the race.
 */
const later = () => new Date(Date.now() + 1000);

let server: http.Server;
let url = "";
let mode: "ok" | "fail" = "ok";
const received: { headers: http.IncomingHttpHeaders; body: string }[] = [];
beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      received.push({ headers: req.headers, body });
      res.statusCode = mode === "ok" ? 200 : 500;
      res.end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
});
afterAll(() => new Promise((r) => server.close(() => r(null))));

describe("inbound webhooks", () => {
  it("maps fields, checks the HMAC, and refuses replays", async () => {
    const { source, hmacSecret } = await createSource(t.db, t.workspaceId, actor, {
      name: "Typeform",
      hmac: true,
      mapper: [
        { from: "data.email", to: "email" },
        { from: "data.name", to: "full_name" },
        { from: "data.city", to: "city", default: "unknown" },
      ],
    });
    const token = source.url!.split("/hooks/in/")[1];
    const body = JSON.stringify({ data: { email: "kim@example.test", name: "Kim Example" } });
    const sig = (b: string) => `sha256=${hmacHex(hmacSecret!, b)}`;
    const h = (extra: Record<string, string> = {}) =>
      new Headers({ "x-signature-256": sig(body), "webhook-id": "d-1", ...extra });

    expect((await receive(t.db, "nope", body, h())).status).toBe(404);
    const bad = await receive(
      t.db,
      token,
      body,
      new Headers({ "x-signature-256": "sha256=00", "webhook-id": "d-x" }),
    );
    expect(bad.status).toBe(401);
    const stale = await receive(
      t.db,
      token,
      body,
      h({ "x-timestamp": String(Math.floor(Date.now() / 1000) - 3600), "webhook-id": "d-stale" }),
    );
    expect(stale.status).toBe(401);

    const ok = await receive(t.db, token, body, h());
    expect(ok.status).toBe(200);
    expect(ok.body.ok).toBe(true);
    const dup = await receive(t.db, token, body, h());
    expect(dup.body).toMatchObject({ ok: true, duplicate: true });

    const log = await listInboundLog(t.db, t.workspaceId, source.id);
    expect(log.map((l) => l.status).sort()).toEqual([
      "accepted",
      "rejected_signature",
      "rejected_signature",
    ]);
    const accepted = log.find((l) => l.status === "accepted")!;
    expect(accepted.mapped).toEqual({
      email: "kim@example.test",
      full_name: "Kim Example",
      city: "unknown",
    });
    expect(accepted.payload).toBe(body);

    const re = await replayLogged(t.db, t.workspaceId, accepted.id, actor);
    expect(re.status).toBe(200);
    expect(
      (await listInboundLog(t.db, t.workspaceId, source.id)).filter((l) => l.status === "accepted"),
    ).toHaveLength(2);
  });
  it("without HMAC it dedupes on the body, rejects non JSON, and the public handler enforces size", async () => {
    const { source } = await createSource(t.db, t.workspaceId, actor, { name: "Plain" });
    const token = source.url!.split("/hooks/in/")[1];
    expect((await receive(t.db, token, "{not json", new Headers())).status).toBe(400);
    expect((await receive(t.db, token, '{"a":1}', new Headers())).status).toBe(200);
    expect((await receive(t.db, token, '{"a":1}', new Headers())).body.duplicate).toBe(true);
    const big = await handleInboundRequest(
      new Request("http://localhost/hooks/in/x", {
        method: "POST",
        headers: { "content-length": "999999" },
        body: "{}",
      }),
      token,
    );
    expect(big.status).toBe(413);
    expect(applyMapper({ a: [{ b: 5 }] }, [{ from: "a.0.b", to: "x" }])).toEqual({ x: 5 });
  });
});

describe("outbound webhooks", () => {
  it("signs with Standard Webhooks, strips sensitive fields, and delivers", async () => {
    received.length = 0;
    mode = "ok";
    const { subscription, secret } = await createSubscription(t.db, t.workspaceId, actor, {
      url,
      events: ["candidate.created"],
      description: "test",
    });
    expect(secret).toMatch(/^whsec_/);
    expect(await emit(t.db, t.workspaceId, "application.created", { id: "a1" })).toBe(0);
    expect(
      await emit(t.db, t.workspaceId, "candidate.created", {
        id: "c1",
        name: "Kim",
        email: "kim@example.test",
      }),
    ).toBe(1);
    const stats = await processOutbox(t.db, { now: later() });
    expect(stats.delivered).toBe(1);
    expect(received).toHaveLength(1);
    const r = received[0];
    const headers = {
      "webhook-id": String(r.headers["webhook-id"]),
      "webhook-timestamp": String(r.headers["webhook-timestamp"]),
      "webhook-signature": String(r.headers["webhook-signature"]),
    };
    expect(verifyStandardWebhook(secret, headers, r.body)).toBe(true);
    expect(verifyStandardWebhook(secret, headers, r.body + " ")).toBe(false);
    expect(
      verifyStandardWebhook("whsec_" + Buffer.from("other").toString("base64"), headers, r.body),
    ).toBe(false);
    const payload = JSON.parse(r.body);
    expect(payload).toMatchObject({ type: "candidate.created", data: { id: "c1", name: "Kim" } });
    expect(payload.data.email).toBeUndefined();
    const [row] = await t.db
      .select()
      .from(webhookSubscriptions)
      .where(eq(webhookSubscriptions.id, subscription.id));
    expect(row.secretEncrypted.startsWith("enc:v1:")).toBe(true);
    expect(decryptText(row.secretEncrypted, `webhook_subscription:${row.id}`)).toBe(secret);
  });
  it("retries with backoff, goes dead after the last attempt, and can be redelivered", async () => {
    received.length = 0;
    mode = "fail";
    await t.db.delete(webhookDeliveriesOut);
    await emit(t.db, t.workspaceId, "candidate.created", { id: "c2" });
    let now = later();
    let stats = await processOutbox(t.db, { now });
    expect(stats.retried).toBe(1);
    let [d] = await t.db.select().from(webhookDeliveriesOut);
    expect(d.status).toBe("failed");
    expect(d.nextAttemptAt.getTime() - now.getTime()).toBe(BACKOFF_SECONDS[0] * 1000);
    expect((await processOutbox(t.db, { now })).retried).toBe(0); // not due yet
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      now = new Date(now.getTime() + 7 * 3600_000);
      stats = await processOutbox(t.db, { now });
    }
    [d] = await t.db.select().from(webhookDeliveriesOut);
    expect(d).toMatchObject({ status: "dead", attempts: MAX_ATTEMPTS });
    expect(new Set(received.map((r) => r.headers["webhook-id"])).size).toBe(1); // same id on every retry
    mode = "ok";
    await redeliver(t.db, t.workspaceId, d.id, actor);
    expect((await processOutbox(t.db, { now: later() })).delivered).toBe(1);
    expect((await listDeliveries(t.db, t.workspaceId))[0].status).toBe("delivered");
  });
  it("refuses unsafe addresses when subscribing and at delivery time", async () => {
    for (const bad of [
      "http://169.254.169.254/latest/meta-data",
      "http://10.0.0.5/x",
      "http://192.168.1.1/",
      "ftp://example.com/x",
      "https://user:pw@example.com/",
    ])
      await expect(
        createSubscription(t.db, t.workspaceId, actor, { url: bad, events: ["*"] }),
      ).rejects.toBeInstanceOf(WebhookError);
    await expect(
      createSubscription(t.db, t.workspaceId, actor, { url, events: ["not.an.event"] }),
    ).rejects.toThrow(/Unknown event/);
    expect(blockedReason("169.254.169.254")).toMatch(/metadata/);
    expect(blockedReason("::ffff:10.1.2.3")).toMatch(/private/);
    expect(() => assertSafeUrl("not a url")).toThrow();
    // a subscription row that points at a private address (for example edited in the database) is marked dead, not delivered
    const { subscription } = await createSubscription(t.db, t.workspaceId, actor, {
      url,
      events: ["lead.received"],
    });
    await t.db
      .update(webhookSubscriptions)
      .set({ url: "http://10.1.2.3/x" })
      .where(eq(webhookSubscriptions.id, subscription.id));
    await t.db.delete(webhookDeliveriesOut);
    received.length = 0;
    await emit(t.db, t.workspaceId, "lead.received", { id: "l1" });
    const s = await processOutbox(t.db, { now: later() });
    expect(s.dead).toBe(1);
    expect(received).toHaveLength(0);
  });
});

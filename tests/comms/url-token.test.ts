/* eslint-disable @typescript-eslint/no-explicit-any */
/** Gupshup and MSG91 cannot sign callbacks: a secret in the callback address is accepted instead. Shown once, hash stored, rotatable, constant time. */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { connectorCredentials, connectors } from "../../src/server/db/schema";
import { handleCommsHook, signForTest } from "../../src/server/comms/hook";
import {
  hashUrlToken,
  urlTokenOk,
  webhookToken,
  webhookUrl,
} from "../../src/server/comms/webhook-auth";
import { runConnectorAction } from "../../src/server/connectors/actions";
import { resetRateLimits } from "../../src/server/rest/limits";
import { connect, fixture, makeActors, stubFetch } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("comms");
let P: Record<string, Actor>;
let restore: () => void;

beforeAll(async () => {
  P = (await makeActors(t)) as never;
  const f = stubFetch(() => ({ body: { status: "success", balance: 1 } }));
  restore = f.restore;
  // no signing secret on purpose: these providers cannot sign
  await connect(
    t,
    P.admin,
    "gupshup",
    { appName: "MagnetDemo", senderNumber: "919800000000" },
    { api_key: "sk_test_key_value_2" },
  );
  await connect(t, P.admin, "msg91", { senderId: "MAGNET" }, { authkey: "ak_test_value_2" });
  return () => restore();
});
beforeEach(() => resetRateLimits());

const rotate = async (type: string) =>
  (await runConnectorAction(
    t.db,
    t.workspaceId,
    type,
    "rotate_webhook_token",
    {},
    {
      dryRun: false,
      userId: P.admin.userId,
      label: "test",
    },
  )) as { callback_url: string };
const tokenOf = (url: string) => new URL(url).searchParams.get("wt")!;

const post = async (
  provider: string,
  payload: unknown,
  o: { wt?: string; headers?: Record<string, string> } = {},
) => {
  const qs = o.wt ? `?wt=${encodeURIComponent(o.wt)}` : "";
  const res = await handleCommsHook(
    new Request(`http://localhost/hooks/comms/x${qs}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(o.headers ?? {}) },
      body: JSON.stringify(payload),
    }),
    t.workspaceId,
    provider,
    webhookToken(t.workspaceId, provider),
  );
  return res.status;
};

describe("callback address secret", () => {
  it("refuses an unsigned callback until a secret exists", async () => {
    expect(await post("gupshup", fixture("gupshup/event-sent.json"))).toBe(401);
    expect(await post("msg91", fixture("msg91/dlr-delivered.json"))).toBe(401);
  });

  it("dry run changes nothing; the real run shows the secret once and stores only a hash", async () => {
    const dry = (await runConnectorAction(
      t.db,
      t.workspaceId,
      "gupshup",
      "rotate_webhook_token",
      {},
      {
        dryRun: true,
      },
    )) as any;
    expect(dry.dry_run).toBe(true);
    const out = await rotate("gupshup");
    const token = tokenOf(out.callback_url);
    expect(out.callback_url.startsWith(webhookUrl(t.workspaceId, "gupshup"))).toBe(true);
    expect(token.length).toBeGreaterThanOrEqual(40);
    const [c] = await t.db.select().from(connectors).where(eq(connectors.type, "gupshup"));
    const rows = await t.db
      .select()
      .from(connectorCredentials)
      .where(eq(connectorCredentials.connectorId, c.id));
    const json = JSON.stringify(rows);
    expect(json).not.toContain(token);
    // the status never reveals it
    const st = (await runConnectorAction(
      t.db,
      t.workspaceId,
      "gupshup",
      "webhook_token_status",
      {},
      {
        dryRun: false,
      },
    )) as any;
    expect(st).toEqual({ set: true, signing_secret_set: false });
  });

  it("accepts the right secret, refuses a wrong, a missing and a header-injected one", async () => {
    const token = tokenOf((await rotate("gupshup")).callback_url);
    expect(await post("gupshup", fixture("gupshup/event-sent.json"), { wt: token })).toBe(200);
    expect(await post("gupshup", fixture("gupshup/event-sent.json"), { wt: token + "x" })).toBe(
      401,
    );
    expect(await post("gupshup", fixture("gupshup/event-sent.json"))).toBe(401);
    // a caller cannot send the internal header itself
    expect(
      await post("gupshup", fixture("gupshup/event-sent.json"), {
        headers: { "x-magnet-url-token": token },
      }),
    ).toBe(401);
  });

  it("rotating replaces the secret at once", async () => {
    const a = tokenOf((await rotate("msg91")).callback_url);
    expect(await post("msg91", fixture("msg91/dlr-delivered.json"), { wt: a })).toBe(200);
    const b = tokenOf((await rotate("msg91")).callback_url);
    expect(b).not.toBe(a);
    expect(await post("msg91", fixture("msg91/dlr-delivered.json"), { wt: a })).toBe(401);
    expect(await post("msg91", fixture("msg91/dlr-delivered.json"), { wt: b })).toBe(200);
  });

  it("a signing secret still wins: the address secret alone no longer passes", async () => {
    const token = tokenOf((await rotate("gupshup")).callback_url);
    const { saveSettings } = await import("../../src/server/connectors/instance");
    await saveSettings(t.db, t.workspaceId, "gupshup", P.admin, {
      config: {},
      credentials: { webhook_secret: "whsec_now_set" },
    });
    const payload = fixture("gupshup/event-sent.json");
    expect(await post("gupshup", payload, { wt: token })).toBe(401);
    const raw = JSON.stringify(payload);
    const res = await handleCommsHook(
      new Request("http://localhost/hooks/comms/x", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-signature": signForTest(raw, "whsec_now_set"),
        },
        body: raw,
      }),
      t.workspaceId,
      "gupshup",
      webhookToken(t.workspaceId, "gupshup"),
    );
    expect(res.status).toBe(200);
  });

  it("compares in constant time on hashes and handles empty input", () => {
    const h = hashUrlToken("abc");
    expect(urlTokenOk("abc", h)).toBe(true);
    expect(urlTokenOk("abd", h)).toBe(false);
    expect(urlTokenOk("", h)).toBe(false);
    expect(urlTokenOk("abc", undefined)).toBe(false);
  });
});

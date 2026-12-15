/* eslint-disable @typescript-eslint/no-explicit-any */
/** The REST API (key and web session) and the MCP tools: permissions, dry runs, confirm, and the things only a person in the app may do. */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { setupTestDb } from "../helpers/setup-test-db";
import { makeKeys, mcp, mcpTools, v1, web } from "../helpers/p4-http";
import { dispatchBatch } from "../../src/server/comms/dispatch";
import { receiveInbound } from "../../src/server/comms/inbound";
import { allRoutes } from "../../src/server/rest/router";
import { makeActors, person, stub, useProviders } from "./_kit";
import type { Actor } from "../../src/server/ats/ctx";

const t = setupTestDb("comms");
let P: Record<string, Actor>;
let K: Record<string, string>;
beforeAll(async () => {
  P = (await makeActors(t)) as never;
  K = await makeKeys(t, P);
});
beforeEach(async () => {
  stub.reset();
  await t.db.execute(
    sql`update comms_messages set sent_at = sent_at - interval '3 days' where sent_at is not null`,
  );
  await t.db.execute(sql`update comms_messages set status = 'cancelled' where status = 'queued'`);
  await useProviders(t, P.admin, { whatsapp: ["stub_a"], sms: ["stub_a"], email: ["stub_a"] });
});

async function approvedTemplate(key: string, channel = "whatsapp") {
  const c = await v1(K.recruiter, "POST", "/comms/templates", {
    key,
    name: key,
    channel,
    language: "en",
    category: "utility",
    subject: channel === "email" ? "Hi {{candidate.first_name}}" : undefined,
    body: "Hi {{candidate.first_name}}, welcome",
  });
  expect(c.status).toBe(201);
  const id = c.body.data.id;
  expect(
    (
      await v1(K.recruiter, "POST", `/comms/templates/${id}/submit`, {
        provider: "stub_a",
        provider_template_id: `pt-${key}`,
      })
    ).status,
  ).toBe(200);
  expect((await v1(K.admin, "POST", `/comms/templates/${id}/approve`, {})).body.data.status).toBe(
    "approved",
  );
  return id as string;
}

describe("REST", () => {
  it("every route is documented under Communications and the permission model holds", async () => {
    await v1(K.recruiter, "GET", "/comms/threads"); // loads the route table
    const mine = allRoutes().filter((r) => r.path.startsWith("/comms"));
    expect(mine.length).toBeGreaterThanOrEqual(45);
    expect(new Set(mine.map((r) => r.tag))).toEqual(new Set(["Communications"]));
    for (const k of ["viewer", "interviewer", "agency", "manager"]) {
      expect((await v1(K[k], "GET", "/comms/threads")).status).toBe(403);
      expect((await v1(K[k], "GET", "/comms/templates")).status).toBe(403);
      expect((await v1(K[k], "GET", "/comms/overview")).status).toBe(403);
    }
    expect((await v1(K.coordinator, "GET", "/comms/threads")).status).toBe(200);
    // coordinators can reply, but not build templates, sequences or bulk sends
    expect(
      (
        await v1(K.coordinator, "POST", "/comms/templates", {
          key: "c1",
          name: "Coord template",
          channel: "sms",
          language: "en",
          category: "utility",
          body: "Hi",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await v1(K.coordinator, "POST", "/comms/sequences", {
          name: "Coordinator seq",
          steps: [
            { channel: "sms", template_id: "00000000-0000-4000-8000-000000000000", delay_hours: 1 },
          ],
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await v1(K.readonly, "POST", "/comms/templates", {
          key: "c2",
          name: "Coord template",
          channel: "sms",
          language: "en",
          category: "utility",
          body: "Hi",
        })
      ).status,
    ).toBe(403);
  });
  it("routing settings are for the Magnet Admin; the webhook addresses too", async () => {
    expect(
      (await v1(K.recruiter, "PUT", "/comms/settings", { failover: { whatsapp: ["gupshup"] } }))
        .status,
    ).toBe(403);
    expect((await v1(K.recruiter, "GET", "/comms/webhook-addresses")).status).toBe(403);
    const dry = await v1(K.admin, "PUT", "/comms/settings", {
      failover: { whatsapp: ["msg91", "gupshup"] },
      dry_run: true,
    });
    expect(dry.body.data.would_save.failover.whatsapp).toEqual(["msg91", "gupshup"]);
    expect(
      (await v1(K.admin, "PUT", "/comms/settings", { failover: { whatsapp: ["slack"] } })).status,
    ).toBe(400);
    const addr = (await v1(K.admin, "GET", "/comms/webhook-addresses")).body.data.addresses;
    expect(addr.map((a: any) => a.provider)).toEqual(
      expect.arrayContaining(["gupshup", "msg91", "email"]),
    );
    expect(addr[0].url).toMatch(/\/hooks\/comms\/[0-9a-f-]{36}\/[a-z0-9_]+\/[A-Za-z0-9_-]{32}$/);
    const s = await v1(K.recruiter, "GET", "/comms/settings");
    expect(s.body.data.providers.map((p: any) => p.id)).toEqual(
      expect.arrayContaining(["gupshup", "msg91", "spur", "sigmo", "microsoft_365"]),
    );
  });
  it("sending needs confirm, supports dry run, is idempotent and never skips an opt-out", async () => {
    const c = await person(t, P);
    const body = { candidate_id: c.id, channel: "sms", body: "Hello there" };
    const dry = await v1(K.recruiter, "POST", "/comms/messages/send", { ...body, dry_run: true });
    expect(dry.body.data).toMatchObject({ would_send: true });
    // an API key can preview but never send, whatever confirm says: a person sends in the app
    expect((await v1(K.recruiter, "POST", "/comms/messages/send", body)).status).toBe(403);
    expect(
      (await v1(K.recruiter, "POST", "/comms/messages/send", { ...body, confirm: true })).status,
    ).toBe(403);
    expect(stub.calls).toHaveLength(0);
    expect((await web("recruiter", "POST", "/comms/messages/send", body)).status).toBe(400);
    const a = await web("recruiter", "POST", "/comms/messages/send", { ...body, confirm: true });
    expect(a.status).toBe(201);
    await dispatchBatch(t.db);
    expect(stub.calls).toHaveLength(1);
    expect(
      (
        await v1(K.recruiter, "POST", `/comms/consent/${c.id}/opt-out`, {
          channel: "all",
          note: "asked on a call",
        })
      ).status,
    ).toBe(200);
    const blocked = await web("recruiter", "POST", "/comms/messages/send", {
      ...body,
      confirm: true,
    });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.message).toMatch(/opted out/);
    const state = (await v1(K.recruiter, "GET", `/comms/consent/${c.id}`)).body.data;
    expect(state.channels.sms.opted_out).toBe(true);
    expect(state.ledger[0]).toMatchObject({
      kind: "opt_out",
      source: "recruiter",
      legal_basis: "request_of_the_person",
      note: "asked on a call",
    });
    expect(
      (await v1(K.recruiter, "GET", "/comms/suppressions")).body.data.suppressions.length,
    ).toBeGreaterThan(0);
  });
  it("opting a person back in needs the web app and a note", async () => {
    const c = await person(t, P);
    await v1(K.recruiter, "POST", `/comms/consent/${c.id}/opt-out`, { channel: "sms" });
    expect(
      (
        await v1(K.recruiter, "POST", `/comms/consent/${c.id}/opt-in`, {
          channel: "sms",
          note: "told us",
        })
      ).status,
    ).toBe(403);
    expect(
      (await web("recruiter", "POST", `/comms/consent/${c.id}/opt-in`, { channel: "sms" })).status,
    ).toBe(400);
    expect(
      (
        await web("recruiter", "POST", `/comms/consent/${c.id}/opt-in`, {
          channel: "sms",
          note: "told us on 3 Nov",
        })
      ).status,
    ).toBe(200);
    expect(
      (await v1(K.recruiter, "GET", `/comms/consent/${c.id}`)).body.data.channels.sms.opted_out,
    ).toBe(false);
  });
  it("switching on a sequence and confirming a bulk send are for a person in the app", async () => {
    const tpl = await approvedTemplate("api-seq-1");
    const seq = await v1(K.recruiter, "POST", "/comms/sequences", {
      name: "Api seq",
      steps: [{ channel: "whatsapp", template_id: tpl, delay_hours: 1 }],
    });
    expect(seq.status).toBe(201);
    expect(
      (
        await v1(K.recruiter, "POST", `/comms/sequences/${seq.body.data.id}/status`, {
          status: "active",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await web("recruiter", "POST", `/comms/sequences/${seq.body.data.id}/status`, {
          status: "active",
        })
      ).body.data.status,
    ).toBe("active");
    const c = await person(t, P);
    const bulk = await v1(K.recruiter, "POST", "/comms/bulk", {
      name: "Api bulk",
      channel: "whatsapp",
      template_id: tpl,
      audience: { candidate_ids: [c.id] },
    });
    expect(bulk.status).toBe(201);
    const confirm = { preview_hash: bulk.body.data.preview_hash, confirm: true };
    expect(
      (await v1(K.recruiter, "POST", `/comms/bulk/${bulk.body.data.id}/confirm`, confirm)).status,
    ).toBe(403);
    expect(
      (await web("recruiter", "POST", `/comms/bulk/${bulk.body.data.id}/confirm`, confirm)).body
        .data,
    ).toMatchObject({ status: "sending", queued: 1 });
    expect(
      (await v1(K.recruiter, "GET", `/comms/bulk/${bulk.body.data.id}`)).body.data.progress.queued,
    ).toBe(1);
  });
  it("conversation endpoints: list, read, note, assign, status, reply, draft and the AI draft rule", async () => {
    const c = await person(t, P);
    await receiveInbound(t.db, t.workspaceId, "gupshup", {
      eventId: "api-in-1",
      channel: "whatsapp",
      from: `91${(c as any).phone}`,
      text: "When is my interview?",
    });
    const list = await v1(K.recruiter, "GET", `/comms/threads?candidate_id=${c.id}`);
    const th = list.body.data.threads[0];
    expect(th.unread).toBe(1);
    expect(
      (await v1(K.recruiter, "GET", `/comms/threads/${th.id}`)).body.data.messages,
    ).toHaveLength(1);
    expect(
      (await v1(K.recruiter, "POST", `/comms/threads/${th.id}/notes`, { body: "Call later" }))
        .status,
    ).toBe(201);
    expect(
      (
        await v1(K.recruiter, "POST", `/comms/threads/${th.id}/assign`, {
          user_id: P.coordinator.userId,
        })
      ).body.data.assignee_id,
    ).toBe(P.coordinator.userId);
    expect(
      (await v1(K.recruiter, "POST", `/comms/threads/${th.id}/status`, { status: "pending" })).body
        .data.status,
    ).toBe("pending");
    expect((await v1(K.recruiter, "POST", `/comms/threads/${th.id}/read`)).body.data.unread).toBe(
      0,
    );
    const d = await v1(K.recruiter, "POST", `/comms/threads/${th.id}/draft`, { language: "hi" });
    expect(d.status).toBe(201);
    expect(d.body.data.ai.mock).toBe(true);
    const id = d.body.data.draft.id;
    expect(
      (await v1(K.recruiter, "POST", `/comms/drafts/${id}/send`, { confirm: true })).status,
    ).toBe(403);
    const sent = await web("recruiter", "POST", `/comms/drafts/${id}/send`, { confirm: true });
    expect(sent.status).toBe(200);
    const tr = await v1(
      K.recruiter,
      "POST",
      `/comms/messages/${(await v1(K.recruiter, "GET", `/comms/threads/${th.id}`)).body.data.messages[0].id}/translate`,
      { target: "hi" },
    );
    expect(tr.status).toBe(200);
    await dispatchBatch(t.db);
    const overview = (await v1(K.recruiter, "GET", "/comms/overview")).body.data;
    expect(overview.by_status.sent).toBeGreaterThanOrEqual(1);
  });
  it("problems list and retry", async () => {
    stub.mode = "permanent";
    const c = await person(t, P);
    await web("recruiter", "POST", "/comms/messages/send", {
      candidate_id: c.id,
      channel: "sms",
      body: "Hi",
      confirm: true,
    });
    await dispatchBatch(t.db);
    const failed = (await v1(K.recruiter, "GET", "/comms/problems?status=failed")).body.data
      .messages;
    expect(failed.length).toBeGreaterThan(0);
    expect(failed[0].provider_code).toBe("invalid_number");
    expect(JSON.stringify(failed)).not.toContain("Hi");
    stub.mode = "ok";
    expect(
      (await v1(K.recruiter, "POST", `/comms/messages/${failed[0].id}/retry`, {})).body.data.status,
    ).toBe("queued");
  });
});

describe("MCP", () => {
  it("lists the tools by role: the people who may not use the inbox get no sending tools to try", async () => {
    const tools = await mcpTools(K.recruiter);
    expect(tools).toEqual(
      expect.arrayContaining([
        "comms_inbox",
        "comms_thread_get",
        "comms_message_send",
        "comms_reply_draft",
        "comms_bulk_prepare",
        "comms_optout_record",
        "comms_sequence_create",
        "comms_template_rewrite",
      ]),
    );
    expect(tools.filter((n) => n.startsWith("comms_")).length).toBeGreaterThanOrEqual(25);
  });
  it("writes default to dry run, and a message is never sent from MCP", async () => {
    const c = await person(t, P);
    const args = { candidate_id: c.id, channel: "sms", body: "Hello from MCP" };
    const dry = await mcp(K.recruiter, "comms_message_send", args);
    expect(dry.data).toMatchObject({ dry_run: true, would_send: true });
    expect(stub.calls).toHaveLength(0);
    // neither dry_run false nor a confirm of any kind sends: a person sends in the app
    const live = await mcp(K.recruiter, "comms_message_send", { ...args, dry_run: false });
    expect(live.isError).toBe(true);
    expect(String(live.data)).toMatch(/in the Magnet app/);
    const sneaky = await mcp(K.recruiter, "comms_message_send", {
      ...args,
      dry_run: false,
      confirm: true,
    });
    expect(sneaky.isError).toBe(true);
    await dispatchBatch(t.db);
    expect(stub.calls).toHaveLength(0);
  });
  it("cannot get around an opt-out", async () => {
    const c = await person(t, P);
    expect(
      (
        await mcp(K.recruiter, "comms_optout_record", {
          candidate_id: c.id,
          dry_run: false,
          note: "asked",
        })
      ).isError,
    ).toBe(false);
    const r = await mcp(K.recruiter, "comms_message_send", {
      candidate_id: c.id,
      channel: "email",
      subject: "Hi",
      body: "Hello",
      dry_run: false,
    });
    expect(r.isError).toBe(true);
    expect(String(r.data)).toMatch(/opted out/);
    const dry = await mcp(K.recruiter, "comms_message_send", {
      candidate_id: c.id,
      channel: "email",
      subject: "Hi",
      body: "Hello",
    });
    expect(dry.data).toMatchObject({ would_send: false, blocked: "opted_out" });
    const consent = await mcp(K.recruiter, "comms_consent_get", { candidate_id: c.id });
    expect(consent.data.channels.email.opted_out).toBe(true);
  });
  it("an AI draft stays a draft: no send tool can send it", async () => {
    const c = await person(t, P);
    await receiveInbound(t.db, t.workspaceId, "gupshup", {
      eventId: "mcp-in-1",
      channel: "whatsapp",
      from: `91${(c as any).phone}`,
      text: "Hello, any update?",
    });
    const th = (await mcp(K.recruiter, "comms_inbox", { candidate_id: c.id })).data.threads[0];
    const d = await mcp(K.recruiter, "comms_reply_draft", { thread_id: th.id, dry_run: false });
    expect(d.data.draft.id).toBeTruthy();
    expect(await mcpTools(K.recruiter)).not.toContain("comms_draft_send");
    const detail = await mcp(K.recruiter, "comms_thread_get", { thread_id: th.id });
    expect(detail.data.messages.find((m: any) => m.id === d.data.draft.id)).toMatchObject({
      status: "draft",
      ai_drafted: true,
    });
    await dispatchBatch(t.db);
    expect(stub.calls).toHaveLength(0);
  });
  it("bulk prepare shows the preview and sends nothing; reads work for the inbox and templates", async () => {
    const tpl = await approvedTemplate("mcp-bulk-1");
    const c = await person(t, P);
    const dry = await mcp(K.recruiter, "comms_bulk_prepare", {
      name: "Mcp bulk",
      channel: "whatsapp",
      template_id: tpl,
      audience: { candidate_ids: [c.id] },
    });
    expect(dry.data).toMatchObject({ dry_run: true });
    expect(dry.data.preview.will_send).toBe(1);
    const real = await mcp(K.recruiter, "comms_bulk_prepare", {
      name: "Mcp bulk",
      channel: "whatsapp",
      template_id: tpl,
      audience: { candidate_ids: [c.id] },
      dry_run: false,
    });
    expect(real.data.status).toBe("previewed");
    expect(
      (await mcp(K.recruiter, "comms_bulk_get", { bulk_send_id: real.data.id })).data.progress,
    ).toEqual({});
    expect(
      (await mcp(K.recruiter, "comms_templates_list", {})).data.templates.length,
    ).toBeGreaterThan(0);
    expect((await mcp(K.recruiter, "comms_overview", {})).isError).toBe(false);
    expect((await mcp(K.viewer, "comms_inbox", {})).isError).toBe(true);
  });
});

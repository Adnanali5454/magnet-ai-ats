/**
 * Bulk sends: choose an audience and an approved template, see exactly who would get it and who would not (and why), see the cost estimate, send
 * a test to yourself, then confirm. Confirming needs the hash of the preview the person looked at, so the audience that is sent to is the audience
 * that was shown. Only a signed-in person confirms. Opt-outs and consent are applied again for every message by the sender.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { commsBulkSends, commsMessages, commsThreads } from "../db/schema";
import { E, audit, fire, has, need, uuidOr404, type Actor } from "../ats/ctx";
import { maskIdentityRows } from "../screening/blind";
import {
  CHANNELS,
  type Channel,
  type Purpose,
  contactAddress,
  loadContact,
  type CandidateContact,
} from "./common";
import { checkMany, GATE_TEXT } from "./consent";
import { enqueueMany } from "./queue";
import { buildVars, extractFields, loadTemplate, renderText } from "./templates";
import { loadConfig } from "./settings";
import { nextAllowed } from "./quiet";
import { kickDispatch } from "./inbox";

export const BULK_MAX = 5000;
/** More recipients than this need a Magnet Admin to confirm (plan 7.12: an approval step above N people). */
export const BULK_ADMIN_ABOVE = 200;
const adminAbove = () => Number(process.env.COMMS_BULK_ADMIN_ABOVE) || BULK_ADMIN_ABOVE;

export const Audience = z
  .object({
    candidate_ids: z.array(z.string().uuid()).max(BULK_MAX).optional(),
    job_id: z.string().uuid().optional(),
    stage_id: z.string().uuid().optional(),
    application_status: z.enum(["active", "rejected", "withdrawn", "hired"]).optional(),
    pool_id: z.string().uuid().optional(),
    source_id: z.string().uuid().optional(),
  })
  .strict()
  .refine((a) => Object.keys(a).length > 0, "Choose who to send to");
export type Audience = z.infer<typeof Audience>;

export const BulkInput = z.object({
  name: z.string().trim().min(2).max(120),
  channel: z.enum(CHANNELS),
  template_id: z.string().uuid(),
  audience: Audience,
});
export type BulkInput = z.input<typeof BulkInput>;

type Row = typeof commsBulkSends.$inferSelect;

async function loadBulk(actor: Actor, id: string): Promise<Row> {
  uuidOr404(id, "bulk send");
  const [b] = await actor.db
    .select()
    .from(commsBulkSends)
    .where(and(eq(commsBulkSends.id, id), eq(commsBulkSends.workspaceId, actor.workspaceId)));
  if (!b) throw E.notFound("No such bulk send");
  return b;
}

export async function resolveAudience(
  db: Db,
  workspaceId: string,
  a: Audience,
): Promise<{ candidateId: string; applicationId: string | null }[]> {
  const w = [sql`c.workspace_id = ${workspaceId}`, sql`c.status not in ('anonymised')`];
  const joins = [] as ReturnType<typeof sql>[];
  if (a.candidate_ids?.length) w.push(sql`c.id in ${a.candidate_ids}`);
  if (a.source_id) w.push(sql`c.source_id = ${a.source_id}`);
  if (a.pool_id)
    joins.push(sql`join pool_members pm on pm.candidate_id = c.id and pm.pool_id = ${a.pool_id}`);
  const needApp = a.job_id || a.stage_id || a.application_status;
  if (needApp) {
    joins.push(sql`join applications ap on ap.candidate_id = c.id`);
    if (a.job_id) w.push(sql`ap.job_id = ${a.job_id}`);
    if (a.stage_id) w.push(sql`ap.stage_id = ${a.stage_id}`);
    w.push(sql`ap.status = ${a.application_status ?? "active"}`);
  }
  const rows = (await db.execute(sql`
    select distinct on (c.id) c.id as candidate_id, ${needApp ? sql`ap.id` : sql`null::uuid`} as application_id
    from candidates c ${sql.join(joins, sql` `)}
    where ${sql.join(w, sql` and `)}
    order by c.id limit ${BULK_MAX + 1}`)) as unknown as {
    candidate_id: string;
    application_id: string | null;
  }[];
  if (rows.length > BULK_MAX)
    throw E.invalid(`That audience is larger than ${BULK_MAX} people. Narrow it down.`);
  return rows.map((r) => ({ candidateId: r.candidate_id, applicationId: r.application_id }));
}

const maskAddr = (s: string) =>
  s.includes("@")
    ? s.replace(/^(.{2}).*(@.*)$/, "$1•••$2")
    : s.replace(/^(.{2}).*(.{2})$/, "$1••••••$2");
const segments = (body: string) =>
  ([...body].some((ch) => ch.charCodeAt(0) > 127)
    ? Math.ceil(body.length / 67)
    : Math.ceil(body.length / 160)) || 1;

async function computePreview(actor: Actor, b: Pick<Row, "channel" | "templateId" | "audience">) {
  const tpl = await loadTemplate(actor.db, actor.workspaceId, b.templateId);
  if (tpl.status !== "approved") throw E.conflict("Only an approved template can be sent in bulk");
  if (tpl.channel !== b.channel) throw E.invalid(`That template is for ${tpl.channel}`);
  const channel = b.channel as Channel;
  const purpose: Purpose = tpl.category === "marketing" ? "marketing" : "outreach";
  const aud = await resolveAudience(actor.db, actor.workspaceId, Audience.parse(b.audience));
  const contacts = new Map<string, CandidateContact>();
  for (const a of aud) {
    const c = await loadContact(actor.db, actor.workspaceId, a.candidateId);
    if (c) contacts.set(c.id, c);
  }
  const lastIn = new Map<string, Date | null>();
  if (channel === "whatsapp" && aud.length) {
    const ts = await actor.db
      .select({ c: commsThreads.candidateId, at: commsThreads.lastInboundAt })
      .from(commsThreads)
      .where(
        and(
          eq(commsThreads.workspaceId, actor.workspaceId),
          eq(commsThreads.channel, "whatsapp"),
          inArray(
            commsThreads.candidateId,
            aud.map((a) => a.candidateId),
          ),
        ),
      );
    for (const t of ts) if (t.c) lastIn.set(t.c, t.at);
  }
  const gates = await checkMany(
    actor.db,
    actor.workspaceId,
    [...contacts.values()].map((c) => ({
      candidateId: c.id,
      status: c.status,
      address: contactAddress(c, channel),
      lastInboundAt: lastIn.get(c.id) ?? null,
    })),
    channel,
    purpose,
  );
  const blocked: Record<string, number> = {
    opted_out: 0,
    no_consent: 0,
    no_contact: 0,
    do_not_contact: 0,
  };
  const eligible: { candidateId: string; applicationId: string | null }[] = [];
  for (const a of aud) {
    const g = gates.get(a.candidateId);
    if (!g) blocked.no_contact++;
    else if (g.ok) eligible.push(a);
    else blocked[g.reason]++;
  }
  const cfg = await loadConfig(actor.db, actor.workspaceId);
  const sampleBody = renderText(
    tpl.body,
    await buildVars(actor.db, actor.workspaceId, {
      candidateId: eligible[0]?.candidateId ?? aud[0]?.candidateId ?? "",
      applicationId: eligible[0]?.applicationId,
      userId: actor.userId,
    }),
  );
  const unit = channel === "sms" ? segments(sampleBody.text) : 1;
  const price = cfg.prices[channel] * unit;
  const start =
    purpose === "marketing" || purpose === "outreach"
      ? nextAllowed(new Date(), cfg.quietHours)
      : new Date();
  const hash = createHash("sha256")
    .update(
      JSON.stringify({
        t: tpl.id,
        v: tpl.version,
        c: channel,
        ids: eligible.map((e) => e.candidateId).sort(),
      }),
    )
    .digest("hex");
  const sample = await maskIdentityRows(
    actor.db,
    actor,
    eligible.slice(0, 8).map((e) => ({
      candidateId: e.candidateId,
      applicationId: e.applicationId,
      name: contacts.get(e.candidateId)!.fullName,
      to: maskAddr(contactAddress(contacts.get(e.candidateId)!, channel) ?? ""),
    })),
    (r) => ({ candidateId: r.candidateId, applicationId: r.applicationId }),
    (r, alias) => ({ ...r, name: alias, to: "hidden" }),
  );
  return {
    eligible,
    contacts,
    hash,
    preview: {
      audience_size: aud.length,
      will_send: eligible.length,
      blocked: { ...blocked, total: aud.length - eligible.length },
      sample: sample.map((s) => ({ candidate_id: s.candidateId, name: s.name, to: s.to })),
      example_message: {
        subject: tpl.subject ? renderText(tpl.subject, {}).text : null,
        body: sampleBody.text,
        missing_values: sampleBody.missing,
      },
      first_send_at: start.toISOString(),
      needs_admin: eligible.length > adminAbove(),
    },
    estimate: {
      currency: "INR",
      per_message: Number(price.toFixed(4)),
      total: Number((price * eligible.length).toFixed(2)),
      segments_per_message: unit,
      note: "An estimate from the prices in Settings. The provider's invoice is the truth.",
    },
  };
}

const view = (b: Row) => ({
  id: b.id,
  name: b.name,
  channel: b.channel,
  template_id: b.templateId,
  audience: b.audience,
  status: b.status,
  preview: b.preview,
  preview_hash: b.previewHash,
  estimate: b.estimate,
  counts: b.counts,
  confirmed_at: b.confirmedAt?.toISOString() ?? null,
  test_sent_at: b.testSentAt?.toISOString() ?? null,
  created_at: b.createdAt.toISOString(),
});

export async function createBulk(actor: Actor, raw: BulkInput, opts: { dryRun?: boolean } = {}) {
  need(actor, "comms.manage");
  const input = BulkInput.parse(raw);
  const p = await computePreview(actor, {
    channel: input.channel,
    templateId: input.template_id,
    audience: input.audience,
  });
  if (opts.dryRun)
    return { dry_run: true, preview: p.preview, estimate: p.estimate, preview_hash: p.hash };
  const [row] = await actor.db
    .insert(commsBulkSends)
    .values({
      workspaceId: actor.workspaceId,
      name: input.name,
      channel: input.channel,
      templateId: input.template_id,
      audience: input.audience,
      status: "previewed",
      preview: p.preview,
      previewHash: p.hash,
      estimate: p.estimate,
      createdBy: actor.userId,
    })
    .returning();
  await audit(actor, "comms.bulk_created", "comms_bulk", row.id, undefined, {
    channel: row.channel,
    will_send: p.preview.will_send,
  });
  return view(row);
}

export async function refreshPreview(actor: Actor, id: string) {
  need(actor, "comms.manage");
  const b = await loadBulk(actor, id);
  if (!["draft", "previewed"].includes(b.status)) throw E.conflict(`This bulk send is ${b.status}`);
  const p = await computePreview(actor, b);
  const [row] = await actor.db
    .update(commsBulkSends)
    .set({ status: "previewed", preview: p.preview, previewHash: p.hash, estimate: p.estimate })
    .where(eq(commsBulkSends.id, b.id))
    .returning();
  return view(row);
}

export async function listBulk(actor: Actor) {
  need(actor, "comms.view");
  const rows = await actor.db
    .select()
    .from(commsBulkSends)
    .where(eq(commsBulkSends.workspaceId, actor.workspaceId))
    .orderBy(desc(commsBulkSends.createdAt))
    .limit(100);
  return { bulk_sends: rows.map(view) };
}

export async function bulkProgress(db: Db, id: string) {
  const rows = (await db.execute(
    sql`select status, count(*)::int n from comms_messages where bulk_send_id = ${id} group by 1`,
  )) as unknown as { status: string; n: number }[];
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
}

export async function getBulk(actor: Actor, id: string) {
  need(actor, "comms.view");
  const b = await loadBulk(actor, id);
  return { ...view(b), progress: await bulkProgress(actor.db, b.id) };
}

const TEST_PER_HOUR = 5;
export async function sendBulkTest(
  actor: Actor,
  id: string,
  input: { to?: string },
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "comms.manage");
  const b = await loadBulk(actor, id);
  const channel = b.channel as Channel;
  // A test goes to the sender's own, verified address only. A person's verified email is the one they signed in with. There is no verified
  // phone number on a profile yet, so WhatsApp and SMS templates cannot be test-sent; nothing here sends to a number someone types in.
  if (channel !== "email")
    throw E.conflict(
      "A test send needs your own verified number, and profiles have none yet. Test the wording by email, or use the preview.",
    );
  const to = actor.email;
  if (input.to && input.to.trim().toLowerCase() !== to.toLowerCase())
    throw E.forbidden("A test goes to your own email only");
  const tpl = await loadTemplate(actor.db, actor.workspaceId, b.templateId);
  if (opts.dryRun) return { dry_run: true, would_send_to: maskAddr(to) };
  const recent = (await actor.db.execute(
    sql`select count(*)::int n from audit_log where actor_user_id = ${actor.userId} and action = 'comms.bulk_test_sent' and created_at > now() - interval '1 hour'`,
  )) as unknown as { n: number }[];
  if ((recent[0]?.n ?? 0) >= TEST_PER_HOUR) throw E.conflict("Too many test sends this hour");
  const { isSuppressed } = await import("./consent");
  if (await isSuppressed(actor.db, actor.workspaceId, { channel, address: to }))
    throw E.conflict(GATE_TEXT.opted_out);
  const values = await buildVars(actor.db, actor.workspaceId, {
    candidateId: "00000000-0000-0000-0000-000000000000",
    userId: actor.userId,
  });
  values["candidate.first_name"] = actor.name.split(" ")[0] ?? "Test";
  values["candidate.full_name"] = actor.name;
  const body = renderText(tpl.body, {
    ...values,
    ...Object.fromEntries(
      extractFields(tpl.body).map((f) => [f.name, values[f.name] ?? `[${f.name}]`]),
    ),
  });
  const { ensureThread, uuidv7, aadMsg, encryptText, addressForSend, addressIdx } =
    await import("./common");
  const thread = await ensureThread(actor.db, actor.workspaceId, {
    channel,
    address: to,
    candidateId: null,
  });
  const mid = uuidv7();
  const addr = addressForSend(channel, to);
  await actor.db.insert(commsMessages).values({
    id: mid,
    workspaceId: actor.workspaceId,
    threadId: thread.id,
    channel,
    direction: "out",
    status: "queued",
    purpose: "transactional",
    legalBasis: "test",
    subjectEnc: tpl.subject ? encryptText(`[Test] ${tpl.subject}`, aadMsg(mid, "subject")) : null,
    bodyEnc: encryptText(`[Test] ${body.text}`, aadMsg(mid, "body")),
    toEnc: encryptText(addr, aadMsg(mid, "to")),
    toIdx: addressIdx(channel, addr),
    templateId: tpl.id,
    createdBy: actor.userId,
    approvedBy: actor.userId,
    approvedAt: new Date(),
    nextAttemptAt: new Date(),
    varsEnc: encryptText(
      JSON.stringify(
        extractFields(tpl.body, tpl.subject).map((f) => values[f.name] ?? f.default ?? ""),
      ),
      aadMsg(mid, "vars"),
    ),
  });
  await actor.db
    .update(commsBulkSends)
    .set({ testSentAt: new Date() })
    .where(eq(commsBulkSends.id, b.id));
  await audit(actor, "comms.bulk_test_sent", "comms_bulk", b.id);
  await kickDispatch();
  return { message_id: mid, to: maskAddr(to) };
}

/** Confirm: only a signed-in person, with the hash of the preview they saw. Queues one message per eligible person. */
export async function confirmBulk(
  actor: Actor,
  id: string,
  input: { preview_hash: string; confirm: boolean },
  opts: { dryRun?: boolean; viaSession: boolean },
) {
  need(actor, "comms.manage");
  const b = await loadBulk(actor, id);
  if (!opts.viaSession) throw E.forbidden("A person confirms a bulk send in the Magnet app");
  if (!["previewed"].includes(b.status)) throw E.conflict(`This bulk send is ${b.status}`);
  const p = await computePreview(actor, b);
  if (p.hash !== input.preview_hash || p.hash !== b.previewHash)
    throw E.conflict(
      "The audience or the template changed since the preview. Look at the new preview and confirm again.",
    );
  if (p.preview.needs_admin && !has(actor, "magnet_admin"))
    throw E.forbidden(`More than ${adminAbove()} people: a Magnet Admin confirms this one`);
  if (opts.dryRun) return { dry_run: true, would_queue: p.preview.will_send, estimate: p.estimate };
  if (!input.confirm) throw E.invalid("Confirm is required");
  const claimed = await actor.db
    .update(commsBulkSends)
    .set({ status: "confirmed", confirmedBy: actor.userId, confirmedAt: new Date() })
    .where(and(eq(commsBulkSends.id, b.id), eq(commsBulkSends.status, "previewed")))
    .returning({ id: commsBulkSends.id });
  if (!claimed.length) throw E.conflict("This bulk send was already confirmed");
  const tpl = await loadTemplate(actor.db, actor.workspaceId, b.templateId);
  const channel = b.channel as Channel;
  const purpose: Purpose = tpl.category === "marketing" ? "marketing" : "outreach";
  let blocked = 0;
  const items: Parameters<typeof enqueueMany>[2] = [];
  for (const e of p.eligible) {
    const contact = p.contacts.get(e.candidateId);
    if (!contact) continue;
    const values = await buildVars(actor.db, actor.workspaceId, {
      candidateId: e.candidateId,
      applicationId: e.applicationId,
      userId: actor.userId,
    });
    const body = renderText(tpl.body, values);
    const subject = tpl.subject
      ? renderText(tpl.subject, values)
      : { text: null as string | null, missing: [] as string[] };
    if (body.missing.length || subject.missing.length) {
      blocked++;
      continue;
    }
    items.push({
      candidateId: e.candidateId,
      channel,
      purpose,
      subject: subject.text,
      body: body.text,
      vars: extractFields(tpl.body, tpl.subject).map((f) => values[f.name] ?? f.default ?? ""),
      language: tpl.language,
      templateId: tpl.id,
      applicationId: e.applicationId,
      bulkSendId: b.id,
      idempotencyKey: `bulk:${b.id}:${e.candidateId}`,
      createdBy: actor.userId,
      approvedBy: actor.userId,
      contact,
    });
  }
  const results = await enqueueMany(actor.db, actor.workspaceId, items);
  const queued = results.filter((r) => r.status === "queued").length;
  blocked += results.length - queued;
  await actor.db
    .update(commsBulkSends)
    .set({ status: "sending", counts: { queued, blocked_at_send: blocked } })
    .where(eq(commsBulkSends.id, b.id));
  await audit(actor, "comms.bulk_confirmed", "comms_bulk", b.id, undefined, {
    queued,
    blocked,
    channel,
  });
  await fire(actor, "comms.bulk_confirmed", { bulk_send_id: b.id, queued });
  await kickDispatch();
  return { id: b.id, status: "sending", queued, blocked_at_send: blocked };
}

export async function cancelBulk(actor: Actor, id: string, opts: { dryRun?: boolean } = {}) {
  need(actor, "comms.manage");
  const b = await loadBulk(actor, id);
  if (["done", "cancelled"].includes(b.status)) throw E.conflict(`This bulk send is ${b.status}`);
  if (opts.dryRun) return { dry_run: true };
  const r = await actor.db
    .update(commsMessages)
    .set({ status: "cancelled", cancelledReason: "bulk_cancelled" })
    .where(and(eq(commsMessages.bulkSendId, b.id), eq(commsMessages.status, "queued")))
    .returning({ id: commsMessages.id });
  await actor.db
    .update(commsBulkSends)
    .set({ status: "cancelled" })
    .where(eq(commsBulkSends.id, b.id));
  await audit(actor, "comms.bulk_cancelled", "comms_bulk", b.id, undefined, {
    cancelled: r.length,
  });
  return { id: b.id, status: "cancelled", cancelled: r.length };
}

/** Marks sending bulk sends done when nothing of theirs is still waiting (called by the sweep job). */
export async function settleBulk(db: Db) {
  const rows = await db.select().from(commsBulkSends).where(eq(commsBulkSends.status, "sending"));
  for (const b of rows) {
    const p = await bulkProgress(db, b.id);
    const waiting = (p.queued ?? 0) + (p.sending ?? 0);
    if (waiting === 0) {
      await db
        .update(commsBulkSends)
        .set({ status: "done", counts: { ...(b.counts as object), ...p } })
        .where(eq(commsBulkSends.id, b.id));
      try {
        const { emit } = await import("../webhooks/outbound");
        await emit(db, b.workspaceId, "comms.bulk_completed", { bulk_send_id: b.id, ...p });
      } catch {
        /* the outbox logs it */
      }
    }
  }
}

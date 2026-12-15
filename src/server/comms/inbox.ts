/**
 * The unified inbox (plan 7.11): threads per address on email, WhatsApp and SMS, tied to the candidate. People assign, set status, write internal
 * notes, translate, ask for an AI reply draft, and send. Every send is a person's confirmed action; an AI draft needs a signed-in person to look at
 * it and send it (an API key or MCP connection cannot send an AI draft). Names, contact details and message text follow blind mode.
 */
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import {
  candidates,
  commsMessages,
  commsNotes,
  commsThreads,
  users,
  applications,
  jobs,
} from "../db/schema";
import { runTask } from "../ai/gateway";
import { E, audit, fire, need, uuidOr404, type Actor } from "../ats/ctx";
import { assessDocument } from "../intake/security";
import {
  maskIdentityRows,
  maskPersonInText,
  aliasOf,
  blindedCandidates,
  notBlindedSql,
} from "../screening/blind";
import { getJobQueue } from "../queue/service";
import { log } from "../log";
import {
  CHANNELS,
  aadMsg,
  aadNote,
  aadThread,
  addressForSend,
  dec,
  encryptText,
  loadContact,
  uuidv7,
  type Channel,
  type Purpose,
} from "./common";
import { GATE_TEXT, checkCanSend, consentStateFor } from "./consent";
import { enqueueMessage } from "./queue";
import { buildVars, extractFields, loadTemplate, renderText } from "./templates";
import { COMMS_LANGUAGES } from "./prompts";

/** Asks the sender to run soon. Best effort: the every-minute job picks the message up anyway. */
export async function kickDispatch() {
  if (process.env.MAGNET_COMMS_INLINE === "on") {
    // single process demos without a worker: send inside the web process
    const { getDb } = await import("../db/client");
    const { dispatchAll } = await import("./dispatch");
    void dispatchAll(getDb(), { budgetMs: 20_000 }).catch((e) =>
      log.warn("inline dispatch failed", { error: e instanceof Error ? e.message : String(e) }),
    );
    return;
  }
  if (process.env.NODE_ENV === "test" && !process.env.MAGNET_COMMS_KICK) return;
  try {
    await getJobQueue().enqueue("comms.dispatch", {}, { singletonKey: "comms.dispatch" });
  } catch (e) {
    log.warn("comms dispatch not kicked", { error: e instanceof Error ? e.message : String(e) });
  }
}

const WINDOW_MS = 24 * 3600_000;
type Thread = typeof commsThreads.$inferSelect;
type Msg = typeof commsMessages.$inferSelect;

async function loadThread(actor: Actor, id: string): Promise<Thread> {
  uuidOr404(id, "thread");
  const [t] = await actor.db
    .select()
    .from(commsThreads)
    .where(and(eq(commsThreads.id, id), eq(commsThreads.workspaceId, actor.workspaceId)));
  if (!t) throw E.notFound("No such conversation");
  return t;
}

export const messageView = (m: Msg, mask?: (s: string | null) => string | null) => {
  const m2 = mask ?? ((s: string | null) => s);
  return {
    id: m.id,
    direction: m.direction,
    channel: m.channel,
    status: m.status,
    purpose: m.purpose,
    legal_basis: m.legalBasis,
    subject: m2(dec(m.subjectEnc, aadMsg(m.id, "subject"))),
    body: m2(dec(m.bodyEnc, aadMsg(m.id, "body"))),
    translation: m.translationEnc
      ? {
          text: m2(dec(m.translationEnc, aadMsg(m.id, "translation"))),
          language: m.translationLang,
        }
      : null,
    provider: m.provider,
    provider_code: m.providerCode,
    error: m.error,
    attempts: m.attempts,
    ai_drafted: m.aiDrafted,
    flagged: m.flagged,
    template_id: m.templateId,
    sequence_enrollment_id: m.sequenceEnrollmentId,
    bulk_send_id: m.bulkSendId,
    cancelled_reason: m.cancelledReason,
    next_attempt_at: m.nextAttemptAt?.toISOString() ?? null,
    created_at: m.createdAt.toISOString(),
    sent_at: m.sentAt?.toISOString() ?? null,
    delivered_at: m.deliveredAt?.toISOString() ?? null,
    read_at: m.readAt?.toISOString() ?? null,
    failed_at: m.failedAt?.toISOString() ?? null,
  };
};

export const ListThreadsQuery = z.object({
  status: z.enum(["open", "pending", "closed"]).optional(),
  assignee: z.string().max(40).optional(), // me | unassigned | user id
  channel: z.enum(CHANNELS).optional(),
  unread: z.coerce.boolean().optional(),
  candidate_id: z.string().uuid().optional(),
  search: z.string().trim().max(100).optional(),
  before: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(40),
});
export type ListThreadsQuery = z.input<typeof ListThreadsQuery>;

export async function listThreads(actor: Actor, raw: ListThreadsQuery = {}) {
  need(actor, "comms.view");
  const q = ListThreadsQuery.parse(raw);
  const where = [eq(commsThreads.workspaceId, actor.workspaceId)];
  if (q.status) where.push(eq(commsThreads.status, q.status));
  if (q.channel) where.push(eq(commsThreads.channel, q.channel));
  if (q.unread) where.push(sql`${commsThreads.unread} > 0`);
  if (q.candidate_id) where.push(eq(commsThreads.candidateId, q.candidate_id));
  if (q.before) where.push(lt(commsThreads.lastMessageAt, new Date(q.before)));
  if (q.assignee === "me")
    where.push(eq(commsThreads.assigneeId, actor.userId ?? "00000000-0000-0000-0000-000000000000"));
  else if (q.assignee === "unassigned") where.push(sql`${commsThreads.assigneeId} is null`);
  else if (q.assignee && /^[0-9a-f-]{36}$/i.test(q.assignee))
    where.push(eq(commsThreads.assigneeId, q.assignee));
  if (q.search) {
    const s = q.search;
    // a name search must not confirm who a blinded candidate is, so blinded candidates are left out of name matches
    const byName = sql`${commsThreads.candidateId} in (select c.id from candidates c where c.workspace_id = ${actor.workspaceId} and c.full_name ilike ${"%" + s.replace(/[%_]/g, "") + "%"} and ${notBlindedSql(actor, "c")})`;
    // text search: decrypt the most recent messages (bounded) and match; names are not stored in the text index
    const recent = await actor.db
      .select()
      .from(commsMessages)
      .where(eq(commsMessages.workspaceId, actor.workspaceId))
      .orderBy(desc(commsMessages.createdAt))
      .limit(3000);
    const needle = s.toLowerCase();
    const hits = new Set<string>();
    // a message counts as the thread's candidate's even when the message row carries no candidate id
    const threadIds = [...new Set(recent.map((m) => m.threadId))];
    const ofThread = new Map<string, string | null>();
    for (let a = 0; a < threadIds.length; a += 1000)
      for (const t of await actor.db
        .select({ id: commsThreads.id, c: commsThreads.candidateId })
        .from(commsThreads)
        .where(inArray(commsThreads.id, threadIds.slice(a, a + 1000))))
        ofThread.set(t.id, t.c);
    const whose = (m: Msg) => m.candidateId ?? ofThread.get(m.threadId) ?? null;
    const blinded = await blindedCandidates(actor.db, actor, [
      ...new Set(recent.map(whose).filter((x): x is string => !!x)),
    ]);
    for (const m of recent) {
      const who = whose(m);
      if (who && blinded.has(who)) continue;
      const b = dec(m.bodyEnc, aadMsg(m.id, "body")) ?? "";
      const sub = dec(m.subjectEnc, aadMsg(m.id, "subject")) ?? "";
      if (b.toLowerCase().includes(needle) || sub.toLowerCase().includes(needle))
        hits.add(m.threadId);
    }
    where.push(hits.size ? sql`(${byName} or ${inArray(commsThreads.id, [...hits])})` : byName);
  }
  const rows = await actor.db
    .select({
      t: commsThreads,
      name: candidates.fullName,
      cstatus: candidates.status,
      assignee: users.name,
    })
    .from(commsThreads)
    .leftJoin(candidates, eq(candidates.id, commsThreads.candidateId))
    .leftJoin(users, eq(users.id, commsThreads.assigneeId))
    .where(and(...where))
    .orderBy(desc(commsThreads.lastMessageAt), desc(commsThreads.id))
    .limit(q.limit + 1);
  const page = rows.slice(0, q.limit);
  const last = await lastMessages(
    actor.db,
    page.map((r) => r.t.id),
  );
  const masked = await maskIdentityRows(
    actor.db,
    actor,
    page.map((r) => ({
      id: r.t.id,
      channel: r.t.channel,
      status: r.t.status,
      unread: r.t.unread,
      assignee: r.t.assigneeId ? { id: r.t.assigneeId, name: r.assignee } : null,
      candidate: r.t.candidateId
        ? { id: r.t.candidateId, name: r.name as string | null, blinded: false }
        : null,
      last_message: last.get(r.t.id) ?? null,
      last_message_at: r.t.lastMessageAt?.toISOString() ?? null,
      last_inbound_at: r.t.lastInboundAt?.toISOString() ?? null,
      do_not_contact: r.cstatus === "do_not_contact",
    })),
    (r) => ({ candidateId: r.candidate?.id }),
    (r, alias) => ({
      ...r,
      candidate: r.candidate ? { ...r.candidate, name: alias, blinded: true } : null,
      last_message: r.last_message
        ? { ...r.last_message, preview: "(hidden while the job is blind)" }
        : null,
    }),
  );
  return {
    threads: masked,
    next_before:
      rows.length > q.limit ? (page[page.length - 1].t.lastMessageAt?.toISOString() ?? null) : null,
  };
}

async function lastMessages(db: Db, threadIds: string[]) {
  const out = new Map<string, { direction: string; status: string; preview: string; at: string }>();
  if (!threadIds.length) return out;
  const rows = (await db.execute(sql`
    select distinct on (thread_id) id, thread_id, direction, status, created_at, body_enc
    from comms_messages where thread_id in ${threadIds} and status <> 'cancelled'
    order by thread_id, created_at desc`)) as unknown as {
    id: string;
    thread_id: string;
    direction: string;
    status: string;
    created_at: Date;
    body_enc: string;
  }[];
  for (const r of rows)
    out.set(r.thread_id, {
      direction: r.direction,
      status: r.status,
      preview: (dec(r.body_enc, aadMsg(r.id, "body")) ?? "").replace(/\s+/g, " ").slice(0, 120),
      at: new Date(r.created_at).toISOString(),
    });
  return out;
}

async function threadCandidate(actor: Actor, threadId: string): Promise<string | null> {
  const [t] = await actor.db
    .select({ c: commsThreads.candidateId })
    .from(commsThreads)
    .where(and(eq(commsThreads.id, threadId), eq(commsThreads.workspaceId, actor.workspaceId)));
  return t?.c ?? null;
}

/** A function that masks the person in any text, for a viewer to whom this candidate is blinded; the identity function otherwise. */
async function personMasker(
  actor: Actor,
  candidateId: string | null,
): Promise<(s: string | null) => string | null> {
  if (!candidateId) return (s) => s;
  const blind = (await blindedCandidates(actor.db, actor, [candidateId])).get(candidateId);
  if (!blind) return (s) => s;
  const contact = await loadContact(actor.db, actor.workspaceId, candidateId);
  if (!contact) return (s) => s;
  const alias = aliasOf(blind.applicationId);
  return (s) =>
    s
      ? maskPersonInText(
          s,
          { name: contact.fullName, email: contact.email, phone: contact.phone },
          alias,
        )
      : s;
}

export async function getThread(actor: Actor, id: string) {
  need(actor, "comms.view");
  const t = await loadThread(actor, id);
  const [cand] = t.candidateId
    ? await actor.db.select().from(candidates).where(eq(candidates.id, t.candidateId))
    : [];
  const blind = t.candidateId
    ? (await blindedCandidates(actor.db, actor, [t.candidateId])).get(t.candidateId)
    : undefined;
  const alias = blind ? aliasOf(blind.applicationId) : null;
  const contact = blind && cand ? await loadContact(actor.db, actor.workspaceId, cand.id) : null;
  const maskText = (s: string | null) =>
    s && alias && cand
      ? maskPersonInText(
          s,
          { name: cand.fullName, email: contact?.email, phone: contact?.phone },
          alias,
        )
      : s;
  const msgs = await actor.db
    .select()
    .from(commsMessages)
    .where(
      and(
        eq(commsMessages.threadId, t.id),
        sql`(${commsMessages.status} <> 'cancelled' or ${commsMessages.cancelledReason} is not null)`,
      ),
    )
    .orderBy(commsMessages.createdAt)
    .limit(500);
  const notes = await actor.db
    .select({ n: commsNotes, name: users.name })
    .from(commsNotes)
    .leftJoin(users, eq(users.id, commsNotes.authorId))
    .where(eq(commsNotes.threadId, t.id))
    .orderBy(commsNotes.createdAt);
  const address = dec(t.addressEnc, aadThread(t.id, "address"));
  const consent = t.candidateId
    ? await consentStateFor(actor.db, actor.workspaceId, t.candidateId)
    : null;
  const apps = t.candidateId
    ? await actor.db
        .select({ id: applications.id, title: jobs.title, status: applications.status })
        .from(applications)
        .innerJoin(jobs, eq(jobs.id, applications.jobId))
        .where(eq(applications.candidateId, t.candidateId))
        .limit(10)
    : [];
  return {
    id: t.id,
    channel: t.channel,
    status: t.status,
    unread: t.unread,
    assignee_id: t.assigneeId,
    address: blind ? null : address,
    candidate: cand
      ? { id: cand.id, name: alias ?? cand.fullName, blinded: !!blind, status: cand.status }
      : null,
    applications: apps.map((a) => ({ id: a.id, job: a.title, status: a.status })),
    window_open: !!t.lastInboundAt && Date.now() - t.lastInboundAt.getTime() < WINDOW_MS,
    last_inbound_at: t.lastInboundAt?.toISOString() ?? null,
    consent,
    messages: msgs.map((m) => messageView(m, maskText)),
    notes: notes.map(({ n, name }) => ({
      id: n.id,
      author: name,
      body: maskText(dec(n.bodyEnc, aadNote(n.id))),
      at: n.createdAt.toISOString(),
    })),
  };
}

export async function markRead(actor: Actor, id: string) {
  need(actor, "comms.view");
  const t = await loadThread(actor, id);
  await actor.db.update(commsThreads).set({ unread: 0 }).where(eq(commsThreads.id, t.id));
  return { id: t.id, unread: 0 };
}

export async function assignThread(
  actor: Actor,
  id: string,
  userId: string | null,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "comms.send");
  const t = await loadThread(actor, id);
  if (userId) {
    const [u] = await actor.db.select({ id: users.id }).from(users).where(eq(users.id, userId));
    if (!u) throw E.invalid("No such person");
  }
  if (opts.dryRun) return { dry_run: true, assignee_id: userId };
  await actor.db.update(commsThreads).set({ assigneeId: userId }).where(eq(commsThreads.id, t.id));
  await audit(
    actor,
    "comms.thread_assigned",
    "comms_thread",
    t.id,
    { assignee_id: t.assigneeId },
    { assignee_id: userId },
  );
  return { id: t.id, assignee_id: userId };
}

export async function setThreadStatus(
  actor: Actor,
  id: string,
  status: "open" | "pending" | "closed",
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "comms.send");
  const t = await loadThread(actor, id);
  if (opts.dryRun) return { dry_run: true, status };
  await actor.db.update(commsThreads).set({ status }).where(eq(commsThreads.id, t.id));
  await audit(actor, "comms.thread_status", "comms_thread", t.id, { status: t.status }, { status });
  return { id: t.id, status };
}

export async function addNote(
  actor: Actor,
  id: string,
  body: string,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "comms.send");
  const t = await loadThread(actor, id);
  const text = body.trim();
  if (!text || text.length > 4000) throw E.invalid("A note is 1 to 4000 characters");
  if (opts.dryRun) return { dry_run: true, would_add: text.length };
  const nid = uuidv7();
  await actor.db.insert(commsNotes).values({
    id: nid,
    workspaceId: actor.workspaceId,
    threadId: t.id,
    authorId: actor.userId,
    bodyEnc: encryptText(text, aadNote(nid)),
  });
  await audit(actor, "comms.note_added", "comms_thread", t.id);
  return { id: nid, thread_id: t.id };
}

// ---- sending ----------------------------------------------------------------------------------------------------------------------

export const SendInput = z.object({
  body: z.string().trim().max(4000).optional(),
  subject: z.string().trim().max(300).optional(),
  template_id: z.string().uuid().optional(),
  variables: z.record(z.string(), z.string().max(500)).optional(),
  /** a person's explicit yes. Without it nothing is sent. */
  confirm: z.boolean().default(false),
});
export type SendInput = z.input<typeof SendInput>;

interface SendTarget {
  candidateId: string;
  channel: Channel;
  applicationId?: string | null;
}

async function prepareContent(actor: Actor, tgt: SendTarget, input: z.output<typeof SendInput>) {
  let body = input.body ?? "";
  let subject = input.subject ?? null;
  let templateId: string | null = null;
  let vars: string[] | undefined;
  let language: string | null = null;
  if (input.template_id) {
    const t = await loadTemplate(actor.db, actor.workspaceId, input.template_id);
    if (t.status !== "approved") throw E.conflict("Only an approved template can be used");
    if (t.channel !== tgt.channel)
      throw E.invalid(`That template is for ${t.channel}, not ${tgt.channel}`);
    const values = await buildVars(actor.db, actor.workspaceId, {
      candidateId: tgt.candidateId,
      applicationId: tgt.applicationId,
      userId: actor.userId,
      extra: input.variables,
    });
    const r = renderText(t.body, values);
    const s = t.subject
      ? renderText(t.subject, values)
      : { text: null as string | null, missing: [] as string[] };
    const missing = [...new Set([...r.missing, ...s.missing])];
    if (missing.length) throw E.invalid(`Missing values for: ${missing.join(", ")}`);
    body = r.text;
    subject = s.text;
    templateId = t.id;
    language = t.language;
    vars = extractFields(t.body, t.subject).map((f) => values[f.name] ?? f.default ?? "");
  }
  if (!body) throw E.invalid("Write a message or choose a template");
  if (tgt.channel === "email" && !subject) throw E.invalid("An email needs a subject");
  return { body, subject, templateId, vars, language };
}

/**
 * A person sends a message to a candidate on one channel. Confirm is required; opt-outs are checked and cannot be bypassed. The send itself
 * needs a signed-in person (`viaSession`): an API key or an MCP connection can preview with dry_run, and the person sends in the app. A
 * `confirm: true` in the request body is never taken as that person's yes by itself.
 */
export async function sendToCandidate(
  actor: Actor,
  tgt: SendTarget,
  raw: SendInput,
  opts: { dryRun?: boolean; viaSession?: boolean } = {},
) {
  need(actor, "comms.send");
  const input = SendInput.parse(raw);
  const contact = await loadContact(actor.db, actor.workspaceId, tgt.candidateId);
  if (!contact) throw E.notFound("No such candidate");
  const content = await prepareContent(actor, tgt, input);
  const address = tgt.channel === "email" ? contact.email : contact.phone;
  const to = address ? addressForSend(tgt.channel, address) : null;
  const [thread] = to
    ? await actor.db
        .select()
        .from(commsThreads)
        .where(
          and(
            eq(commsThreads.workspaceId, actor.workspaceId),
            eq(commsThreads.channel, tgt.channel),
            eq(commsThreads.candidateId, contact.id),
          ),
        )
        .limit(1)
    : [];
  const inWindow =
    !!thread?.lastInboundAt && Date.now() - thread.lastInboundAt.getTime() < WINDOW_MS;
  if (tgt.channel === "whatsapp" && !inWindow && !content.templateId)
    throw E.conflict(
      "It has been more than 24 hours since this person wrote. Use an approved WhatsApp template.",
    );
  const purpose: Purpose = inWindow ? "transactional" : "outreach";
  const gate = await checkCanSend(actor.db, actor.workspaceId, {
    candidateId: contact.id,
    candidateStatus: contact.status,
    channel: tgt.channel,
    address: to,
    purpose,
    lastInboundAt: thread?.lastInboundAt ?? null,
  });
  if (!gate.ok) {
    if (opts.dryRun)
      return {
        dry_run: true,
        would_send: false,
        blocked: gate.reason,
        why: GATE_TEXT[gate.reason],
      };
    throw E.conflict(GATE_TEXT[gate.reason]);
  }
  if (opts.dryRun)
    return {
      dry_run: true,
      would_send: true,
      channel: tgt.channel,
      purpose,
      legal_basis: gate.legalBasis,
      subject: content.subject,
      body: content.body,
      note: "Nothing was sent. Send again with confirm true.",
    };
  if (!opts.viaSession)
    throw E.forbidden(
      "A person sends a message in the Magnet app. This connection can only preview it with dry_run.",
    );
  if (!input.confirm)
    throw E.invalid("Confirm is required: a person must say yes before a message is sent");
  const r = await enqueueMessage(actor.db, actor.workspaceId, {
    candidateId: contact.id,
    channel: tgt.channel,
    purpose,
    subject: content.subject,
    body: content.body,
    vars: content.vars,
    language: content.language,
    templateId: content.templateId,
    applicationId: tgt.applicationId,
    createdBy: actor.userId,
    approvedBy: actor.userId,
    contact,
  });
  if (r.status === "blocked") throw E.conflict(GATE_TEXT[r.reason]);
  await audit(actor, "comms.message_queued", "comms_message", r.id, undefined, {
    channel: tgt.channel,
    template_id: content.templateId,
  });
  await kickDispatch();
  return { id: r.id, status: "queued", channel: tgt.channel };
}

export async function replyInThread(
  actor: Actor,
  threadId: string,
  raw: SendInput,
  opts: { dryRun?: boolean; viaSession?: boolean } = {},
) {
  need(actor, "comms.send");
  const t = await loadThread(actor, threadId);
  if (!t.candidateId) throw E.conflict("This number or address is not matched to a candidate yet");
  return sendToCandidate(
    actor,
    { candidateId: t.candidateId, channel: t.channel as Channel, applicationId: t.applicationId },
    raw,
    opts,
  );
}

// ---- AI reply drafts and translation (a person reads and sends; the model sends nothing) --------------------------------------------------

export const DraftInput = z.object({
  language: z.string().max(12).default("en"),
  tone: z.string().max(40).default("friendly"),
});

export async function draftReply(
  actor: Actor,
  threadId: string,
  raw: z.input<typeof DraftInput> = {},
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "comms.send");
  const input = DraftInput.parse(raw);
  if (!(COMMS_LANGUAGES as readonly string[]).includes(input.language))
    throw E.invalid("That language is not supported");
  const t = await loadThread(actor, threadId);
  if (!t.candidateId) throw E.conflict("This address is not matched to a candidate yet");
  const contact = await loadContact(actor.db, actor.workspaceId, t.candidateId);
  if (!contact) throw E.notFound("No such candidate");
  const recent = await actor.db
    .select()
    .from(commsMessages)
    .where(
      and(
        eq(commsMessages.threadId, t.id),
        inArray(commsMessages.direction, ["in", "out"]),
        sql`${commsMessages.status} not in ('cancelled','draft','blocked')`,
      ),
    )
    .orderBy(desc(commsMessages.createdAt))
    .limit(8);
  const thread = recent.reverse().map((m) => {
    const text = dec(m.bodyEnc, aadMsg(m.id, "body")) ?? "";
    // candidate text passes the security layer first: instruction-like sentences are cut out before any model sees it
    const safe = m.direction === "in" ? assessDocument({ text }).modelText : text;
    return { direction: m.direction as "in" | "out", text: safe.slice(0, 1500) };
  });
  if (!thread.some((m) => m.direction === "in"))
    throw E.conflict("There is nothing to reply to yet");
  const [app] = t.applicationId
    ? await actor.db
        .select({ title: jobs.title })
        .from(applications)
        .innerJoin(jobs, eq(jobs.id, applications.jobId))
        .where(eq(applications.id, t.applicationId))
    : [];
  if (opts.dryRun)
    return { dry_run: true, would_draft_from: thread.length, language: input.language };
  const { output, meta } = await runTask(
    { db: actor.db, workspaceId: actor.workspaceId, userId: actor.userId ?? undefined },
    "comms_reply",
    {
      channel: t.channel as Channel,
      candidateFirstName: contact.fullName.split(" ")[0] ?? "",
      jobTitle: app?.title ?? "the role",
      language: input.language,
      tone: input.tone,
      thread,
    },
  );
  const id = uuidv7();
  const address = dec(t.addressEnc, aadThread(t.id, "address")) ?? "";
  await actor.db.insert(commsMessages).values({
    id,
    workspaceId: actor.workspaceId,
    threadId: t.id,
    candidateId: contact.id,
    applicationId: t.applicationId,
    channel: t.channel,
    direction: "out",
    status: "draft",
    purpose: "outreach",
    subjectEnc: output.subject ? encryptText(output.subject, aadMsg(id, "subject")) : null,
    bodyEnc: encryptText(output.body, aadMsg(id, "body")),
    toEnc: encryptText(address, aadMsg(id, "to")),
    language: input.language,
    aiDrafted: true,
    createdBy: actor.userId,
  });
  await audit(actor, "comms.reply_drafted", "comms_message", id, undefined, {
    model: meta.model,
    prompt_version: meta.promptVersion,
  });
  await fire(actor, "message.reply_drafted", { message_id: id, thread_id: t.id });
  return {
    draft: { id, subject: output.subject, body: output.body, language: input.language },
    ai: {
      provider: meta.providerLabel,
      model: meta.model,
      prompt_version: meta.promptVersion,
      mock: meta.mock,
      at: new Date().toISOString(),
    },
    note: "A draft. Read it, change it if you like, then send it yourself.",
  };
}

async function loadDraft(actor: Actor, id: string): Promise<Msg> {
  uuidOr404(id, "draft");
  const [m] = await actor.db
    .select()
    .from(commsMessages)
    .where(and(eq(commsMessages.id, id), eq(commsMessages.workspaceId, actor.workspaceId)));
  if (!m || m.status !== "draft" || m.direction !== "out") throw E.notFound("No such draft");
  return m;
}

export async function editDraft(
  actor: Actor,
  id: string,
  patch: { body?: string; subject?: string | null },
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "comms.send");
  const m = await loadDraft(actor, id);
  if (opts.dryRun) return { dry_run: true };
  await actor.db
    .update(commsMessages)
    .set({
      ...(patch.body !== undefined
        ? { bodyEnc: encryptText(patch.body.trim().slice(0, 4000) || " ", aadMsg(m.id, "body")) }
        : {}),
      ...(patch.subject !== undefined
        ? {
            subjectEnc: patch.subject
              ? encryptText(patch.subject.slice(0, 300), aadMsg(m.id, "subject"))
              : null,
          }
        : {}),
    })
    .where(eq(commsMessages.id, m.id));
  return { id: m.id };
}

export async function discardDraft(actor: Actor, id: string, opts: { dryRun?: boolean } = {}) {
  need(actor, "comms.send");
  const m = await loadDraft(actor, id);
  if (opts.dryRun) return { dry_run: true };
  await actor.db
    .update(commsMessages)
    .set({ status: "cancelled", cancelledReason: "discarded" })
    .where(eq(commsMessages.id, m.id));
  return { id: m.id, discarded: true };
}

/** A person sends a draft. An AI draft can only be sent by a signed-in person (viaSession), never by an API key or an MCP connection. */
export async function sendDraft(
  actor: Actor,
  id: string,
  input: { confirm: boolean; body?: string; subject?: string },
  opts: { dryRun?: boolean; viaSession: boolean },
) {
  need(actor, "comms.send");
  const m = await loadDraft(actor, id);
  if (m.aiDrafted && !opts.viaSession)
    throw E.forbidden("An AI draft is read and sent by a person in the Magnet app");
  const body = (input.body ?? dec(m.bodyEnc, aadMsg(m.id, "body")) ?? "").trim();
  const subject = input.subject ?? dec(m.subjectEnc, aadMsg(m.id, "subject")) ?? undefined;
  const r = await sendToCandidate(
    actor,
    { candidateId: m.candidateId!, channel: m.channel as Channel, applicationId: m.applicationId },
    { body, subject, confirm: input.confirm },
    { dryRun: opts.dryRun, viaSession: opts.viaSession },
  );
  if (opts.dryRun || !("id" in r) || typeof r.id !== "string") return r;
  const sentId: string = r.id;
  // the draft row was only a holder: it is replaced by the queued message, which records that a person approved it
  await actor.db
    .update(commsMessages)
    .set({ aiDrafted: m.aiDrafted, status: "cancelled", cancelledReason: "sent_as_new" })
    .where(eq(commsMessages.id, m.id));
  await actor.db
    .update(commsMessages)
    .set({ aiDrafted: false, approvedBy: actor.userId, approvedAt: new Date() })
    .where(eq(commsMessages.id, sentId));
  return r;
}

export async function translateMessage(
  actor: Actor,
  messageId: string,
  target: string,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "comms.view");
  uuidOr404(messageId, "message");
  if (!(COMMS_LANGUAGES as readonly string[]).includes(target))
    throw E.invalid("That language is not supported");
  const [m] = await actor.db
    .select()
    .from(commsMessages)
    .where(and(eq(commsMessages.id, messageId), eq(commsMessages.workspaceId, actor.workspaceId)));
  if (!m) throw E.notFound("No such message");
  if (opts.dryRun) return { dry_run: true, target };
  const mask = await personMasker(
    actor,
    m.candidateId ?? (await threadCandidate(actor, m.threadId)),
  );
  const text = dec(m.bodyEnc, aadMsg(m.id, "body")) ?? "";
  const { output, meta } = await runTask(
    { db: actor.db, workspaceId: actor.workspaceId, userId: actor.userId ?? undefined },
    "comms_translate",
    { text, target },
  );
  await actor.db
    .update(commsMessages)
    .set({
      translationEnc: encryptText(output.text, aadMsg(m.id, "translation")),
      translationLang: output.language,
    })
    .where(eq(commsMessages.id, m.id));
  return {
    message_id: m.id,
    text: mask(output.text) ?? output.text,
    language: output.language,
    ai: {
      provider: meta.providerLabel,
      model: meta.model,
      prompt_version: meta.promptVersion,
      mock: meta.mock,
    },
  };
}

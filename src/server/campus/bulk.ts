/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Bulk tools of a campus drive (plan 7.16). Every one is preview first, confirm second, and the confirm carries the hash of the preview, so the
 * people acted on are the people shown. They reuse the existing engines: test invites (Phase 3B), interview scheduling (Phase 3), messages and
 * letters through the communication hub (consent and opt-outs are applied there, never bypassed), offers through the Phase 4 approval chain.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { parseIn } from "../offers/parse";
import { E, audit, fire, need, uuidOr404, type Actor } from "../ats/ctx";
import { campusBatches, campusStudents, offers } from "../db/schema";
import { createInvites } from "../assessments/invites";
import { createInterview } from "../interviews/service";
import { createBulk } from "../comms/bulk";
import { CHANNELS } from "../comms/common";
import { createOffer, submitOffer } from "../offers/service";
import { CompInput } from "../offers/comp";
import { OPEN_OFFER_STATUSES } from "@/lib/offers";
import { decryptText, encryptText } from "../security/crypto";
import { chunk, loadDrive, previewHash } from "./common";

type Drive = Awaited<ReturnType<typeof loadDrive>>;
type Student = typeof campusStudents.$inferSelect;

async function newBatch(
  actor: Actor,
  d: Drive,
  kind: string,
  hash: string,
  params: unknown,
  counts: unknown,
) {
  const [b] = await actor.db
    .insert(campusBatches)
    .values({
      workspaceId: actor.workspaceId,
      driveId: d.id,
      kind,
      previewHash: hash,
      params: params as any,
      counts: counts as any,
      createdBy: actor.userId,
    })
    .returning();
  return b;
}
async function claimBatch(
  actor: Actor,
  d: Drive,
  kind: string,
  input: { batch_id: string; preview_hash: string },
) {
  const [b] = await actor.db
    .select()
    .from(campusBatches)
    .where(
      and(
        eq(campusBatches.id, uuidOr404(input.batch_id, "batch")),
        eq(campusBatches.driveId, d.id),
        eq(campusBatches.kind, kind),
      ),
    );
  if (!b) throw E.notFound("No such preview");
  if (b.status !== "previewed") throw E.conflict(`This preview is ${b.status}`);
  if (b.previewHash !== input.preview_hash)
    throw E.conflict("The preview changed. Look at the new preview and confirm again.");
  return b;
}
const finish = (actor: Actor, id: string, counts: unknown) =>
  actor.db
    .update(campusBatches)
    .set({
      status: "done",
      confirmedBy: actor.userId,
      confirmedAt: new Date(),
      counts: counts as any,
    })
    .where(and(eq(campusBatches.id, id), eq(campusBatches.status, "previewed")))
    .returning({ id: campusBatches.id });
const studentsOf = (actor: Actor, driveId: string, statuses: string[]) =>
  actor.db
    .select()
    .from(campusStudents)
    .where(and(eq(campusStudents.driveId, driveId), inArray(campusStudents.status, statuses)));

/* ------------------------------------------------------------------ test invites */

export const InviteBatchInput = z.object({
  channel: z.enum(["link", "email", "whatsapp"]).default("email"),
  expires_in_days: z.number().int().min(1).max(60).optional(),
});

async function inviteTargets(actor: Actor, d: Drive) {
  const regs = await studentsOf(actor, d.id, ["registered", "late"]);
  const skipped = { late: 0, awaiting_approval: 0, no_application: 0 };
  const ok: Student[] = [];
  for (const s of regs) {
    if (s.late || s.status === "late") skipped.late++;
    else if (!s.approved) skipped.awaiting_approval++;
    else if (!s.applicationId) skipped.no_application++;
    else ok.push(s);
  }
  return { ok, skipped };
}

export async function previewInvites(
  actor: Actor,
  driveId: string,
  raw: z.input<typeof InviteBatchInput>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  const d = await loadDrive(actor, driveId);
  const i = parseIn(InviteBatchInput, raw);
  if (!d.assessmentId) throw E.conflict("Link a published test to this drive first");
  const t = await inviteTargets(actor, d);
  const hash = previewHash(
    "invites",
    t.ok.map((s) => s.id),
    { c: i.channel, a: d.assessmentId },
  );
  const out = {
    would_invite: t.ok.length,
    skipped: t.skipped,
    channel: i.channel,
    preview_hash: hash,
  };
  if (opts.dryRun) return { dry_run: true, ...out };
  const b = await newBatch(actor, d, "invites", hash, i, { ...out });
  return { dry_run: false, batch_id: b.id, ...out };
}

export async function confirmInvites(
  actor: Actor,
  driveId: string,
  input: { batch_id: string; preview_hash: string },
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  const d = await loadDrive(actor, driveId);
  const b = await claimBatch(actor, d, "invites", input);
  const i = parseIn(InviteBatchInput, b.params);
  const t = await inviteTargets(actor, d);
  const hash = previewHash(
    "invites",
    t.ok.map((s) => s.id),
    { c: i.channel, a: d.assessmentId },
  );
  if (hash !== b.previewHash)
    throw E.conflict("Students changed since the preview. Preview again.");
  if (opts.dryRun) return { dry_run: true, would_invite: t.ok.length };
  if (!(await finish(actor, b.id, { invited: 0, pending: t.ok.length })).length)
    throw E.conflict("Already confirmed");
  let invited = 0;
  const skipped: { application_id: string; reason: string }[] = [];
  const links: string[] = [];
  for (const part of chunk(t.ok, 400)) {
    const r: any = await createInvites(actor, d.assessmentId!, {
      application_ids: part.map((s) => s.applicationId!),
      channel: i.channel,
      expires_in_days: i.expires_in_days,
    });
    invited += r.invited;
    for (const s of r.skipped ?? []) skipped.push(s);
    for (const iv of r.invites ?? []) if (iv.link) links.push(iv.link);
    // everyone who now holds an invite (new or already open) is "invited"
    const skippedOpen = new Set(
      (r.skipped ?? [])
        .filter((x: any) => /open invite|finished/.test(x.reason))
        .map((x: any) => x.application_id),
    );
    const have = new Set<string>([
      ...(r.invites ?? []).map((x: any) => x.application_id),
      ...skippedOpen,
    ]);
    const ids = part.filter((s) => have.has(s.applicationId!)).map((s) => s.id);
    if (ids.length)
      await actor.db
        .update(campusStudents)
        .set({ status: "invited" })
        .where(inArray(campusStudents.id, ids));
  }
  await actor.db
    .update(campusBatches)
    .set({ counts: { invited, skipped: skipped.length } })
    .where(eq(campusBatches.id, b.id));
  await audit(actor, "campus.invites_sent", "campus_drive", d.id, undefined, {
    invited,
    skipped: skipped.length,
  });
  await fire(actor, "campus.invites_sent", { drive_id: d.id, invited, channel: i.channel });
  return { dry_run: false, invited, skipped, ...(i.channel === "link" ? { links } : {}) };
}

/* -------------------------------------------------------- interview scheduling */

export const PanelInput = z.object({
  name: z.string().trim().min(1).max(60),
  user_ids: z.array(z.string().uuid()).min(1).max(6),
  room: z.string().trim().max(120).optional(),
});
export const ScheduleBatchInput = z.object({
  panels: z.array(PanelInput).min(1).max(40),
  start: z.string().datetime({ offset: true }),
  slot_minutes: z.number().int().min(10).max(120).default(20),
  type: z.enum(["onsite", "group_discussion", "walk_in"]).default("onsite"),
  override: z.boolean().default(false),
});

/** Students go to the panels in turn, and each panel's rooms fill slot after slot, so every panel works at once and nobody waits in two places. */
export function planSchedule<T extends { id: string }>(
  students: T[],
  panels: { name: string }[],
  startMs: number,
  slotMin: number,
) {
  const next = panels.map(() => startMs);
  return students.map((s, n) => {
    const p = n % panels.length;
    const at = next[p];
    next[p] += slotMin * 60_000;
    return { student: s, panelIdx: p, startsAt: new Date(at) };
  });
}

async function scheduleTargets(actor: Actor, d: Drive) {
  const rows = await studentsOf(actor, d.id, ["shortlisted"]);
  return rows
    .filter((s) => s.applicationId && !s.interviewId)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
}

export async function previewSchedule(
  actor: Actor,
  driveId: string,
  raw: z.input<typeof ScheduleBatchInput>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  need(actor, "interviews.manage");
  const d = await loadDrive(actor, driveId);
  const i = parseIn(ScheduleBatchInput, raw);
  const targets = await scheduleTargets(actor, d);
  const rows = planSchedule(targets, i.panels, new Date(i.start).getTime(), i.slot_minutes);
  const per = i.panels.map((p, n) => {
    const mine = rows.filter((r) => r.panelIdx === n);
    return {
      panel: p.name,
      room: p.room ?? null,
      students: mine.length,
      first: mine[0]?.startsAt.toISOString() ?? null,
      last: mine.length
        ? new Date(mine[mine.length - 1].startsAt.getTime() + i.slot_minutes * 60_000).toISOString()
        : null,
    };
  });
  const hash = previewHash(
    "schedule",
    rows.map((r) => `${r.student.id}:${r.panelIdx}:${r.startsAt.toISOString()}`),
    i,
  );
  const out = { would_schedule: rows.length, panels: per, preview_hash: hash };
  if (opts.dryRun) return { dry_run: true, ...out };
  const b = await newBatch(actor, d, "schedule", hash, i, { would_schedule: rows.length });
  return { dry_run: false, batch_id: b.id, ...out };
}

export async function confirmSchedule(
  actor: Actor,
  driveId: string,
  input: { batch_id: string; preview_hash: string },
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  need(actor, "interviews.manage");
  const d = await loadDrive(actor, driveId);
  const b = await claimBatch(actor, d, "schedule", input);
  const i = parseIn(ScheduleBatchInput, b.params);
  const rows = planSchedule(
    await scheduleTargets(actor, d),
    i.panels,
    new Date(i.start).getTime(),
    i.slot_minutes,
  );
  const hash = previewHash(
    "schedule",
    rows.map((r) => `${r.student.id}:${r.panelIdx}:${r.startsAt.toISOString()}`),
    i,
  );
  if (hash !== b.previewHash)
    throw E.conflict("Shortlist changed since the preview. Preview again.");
  if (opts.dryRun) return { dry_run: true, would_schedule: rows.length };
  if (!(await finish(actor, b.id, { scheduled: 0 })).length) throw E.conflict("Already confirmed");
  let scheduled = 0;
  const failed: { student_id: string; reason: string }[] = [];
  for (const r of rows) {
    const panel = i.panels[r.panelIdx];
    try {
      const iv: any = await createInterview(actor, {
        application_id: r.student.applicationId!,
        type: i.type,
        mode: "fixed",
        start: r.startsAt.toISOString(),
        duration_min: i.slot_minutes,
        timezone: d.timezone,
        provider: "manual",
        participants: panel.user_ids.map((u) => ({ user_id: u })),
        location: panel.room ?? d.venue ?? undefined,
        title: `${d.name}: ${panel.name}`,
        override: i.override,
        idempotency_key: `campus-${b.id.slice(0, 8)}-${r.student.id}`,
      } as any);
      await actor.db
        .update(campusStudents)
        .set({ interviewId: iv.id })
        .where(eq(campusStudents.id, r.student.id));
      scheduled++;
    } catch (e) {
      failed.push({
        student_id: r.student.id,
        reason: e instanceof Error ? e.message : "could not schedule",
      });
    }
  }
  await actor.db
    .update(campusBatches)
    .set({ counts: { scheduled, failed: failed.length } })
    .where(eq(campusBatches.id, b.id));
  await audit(actor, "campus.interviews_scheduled", "campus_drive", d.id, undefined, {
    scheduled,
    failed: failed.length,
  });
  await fire(actor, "campus.interviews_scheduled", {
    drive_id: d.id,
    scheduled,
    failed: failed.length,
  });
  return { dry_run: false, scheduled, failed };
}

/* ---------------------------------------------------- messages and status letters */

export const AUDIENCE_STATUSES = [
  "registered",
  "late",
  "invited",
  "tested",
  "no_show",
  "shortlisted",
  "waitlisted",
  "not_selected",
  "offered",
] as const;
export const StageMessageInput = z.object({
  status: z.enum(AUDIENCE_STATUSES),
  channel: z.enum(CHANNELS),
  template_id: z.string().uuid(),
});

/**
 * "Bulk messages per stage" are bulk sends of the communication hub: the audience is the students in that stage, the template must be approved,
 * a person confirms in the hub, and consent, opt-outs, quiet hours and provider caps are applied there. Nothing here sends.
 */
export async function previewStageMessage(
  actor: Actor,
  driveId: string,
  raw: z.input<typeof StageMessageInput>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  need(actor, "comms.manage");
  const d = await loadDrive(actor, driveId);
  const i = parseIn(StageMessageInput, raw);
  const rows = await studentsOf(actor, d.id, [i.status]);
  if (!rows.length) throw E.conflict("Nobody is in that stage");
  const bulk: any = await createBulk(
    actor,
    {
      name: `${d.name}: ${i.status.replace("_", " ")}`.slice(0, 120),
      channel: i.channel,
      template_id: i.template_id,
      audience: { candidate_ids: rows.map((r) => r.candidateId) },
    },
    { dryRun: opts.dryRun },
  );
  if (opts.dryRun) return { dry_run: true, students: rows.length, ...bulk };
  await newBatch(
    actor,
    d,
    "messages",
    bulk.preview_hash,
    { ...i, bulk_send_id: bulk.id },
    { students: rows.length },
  );
  await audit(actor, "campus.messages_queued", "campus_drive", d.id, undefined, {
    bulk_send_id: bulk.id,
    students: rows.length,
  });
  await fire(actor, "campus.messages_queued", {
    drive_id: d.id,
    bulk_send_id: bulk.id,
    students: rows.length,
  });
  return {
    dry_run: false,
    students: rows.length,
    bulk_send: bulk,
    next: "A person confirms this bulk send in Inbox > Bulk sends. Opt-outs and consent are applied there.",
  };
}

export const LettersInput = z.object({
  channel: z.enum(CHANNELS).default("email"),
  templates: z
    .object({
      shortlisted: z.string().uuid().optional(),
      waitlisted: z.string().uuid().optional(),
      not_selected: z.string().uuid().optional(),
    })
    .refine((t) => Object.values(t).some(Boolean), "Choose a template for at least one result"),
});
/** Status letters: one comms bulk send per result (published results only), each from its own approved template. */
export async function previewLetters(
  actor: Actor,
  driveId: string,
  raw: z.input<typeof LettersInput>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  need(actor, "comms.manage");
  const d = await loadDrive(actor, driveId);
  const i = parseIn(LettersInput, raw);
  const out: { result: string; students: number; bulk_send_id?: string; will_send?: number }[] = [];
  for (const [result, tpl] of Object.entries(i.templates)) {
    if (!tpl) continue;
    const rows = (await studentsOf(actor, d.id, [result])).filter((s) => s.resultPublishedAt);
    if (!rows.length) {
      out.push({ result, students: 0 });
      continue;
    }
    const bulk: any = await createBulk(
      actor,
      {
        name: `${d.name}: ${result.replace("_", " ")} letters`.slice(0, 120),
        channel: i.channel,
        template_id: tpl,
        audience: { candidate_ids: rows.map((r) => r.candidateId) },
      },
      { dryRun: opts.dryRun },
    );
    out.push({
      result,
      students: rows.length,
      bulk_send_id: bulk.id,
      will_send: bulk.preview?.will_send,
    });
  }
  if (!opts.dryRun) {
    await newBatch(
      actor,
      d,
      "letters",
      previewHash(
        "letters",
        out.map((o) => `${o.result}:${o.bulk_send_id ?? ""}`),
      ),
      i,
      { groups: out.length },
    );
    await audit(actor, "campus.letters_sent", "campus_drive", d.id, undefined, {
      groups: out.length,
    });
    await fire(actor, "campus.letters_sent", { drive_id: d.id, groups: out.length });
  }
  return {
    dry_run: !!opts.dryRun,
    letters: out,
    next: "A person confirms each bulk send in Inbox > Bulk sends.",
  };
}

/* ------------------------------------------------------------------ bulk offers */

export const OfferBatchInput = z.object({
  designation: z.string().trim().min(1).max(120),
  location: z.string().trim().min(1).max(120),
  joining_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  department: z.string().trim().max(120).optional(),
  employment_type: z.enum(["full_time", "intern", "contract"]).default("full_time"),
  compensation: CompInput,
  template_id: z.string().uuid().nullable().optional(),
  student_ids: z.array(z.string().uuid()).max(5000).optional(),
});

async function offerTargets(actor: Actor, d: Drive, only?: string[]) {
  const rows = (await studentsOf(actor, d.id, ["shortlisted"])).filter(
    (s) => s.applicationId && s.resultPublishedAt && (!only || only.includes(s.id)),
  );
  if (!rows.length) return { ok: [] as Student[], open: 0 };
  const open = await actor.db
    .select({ a: offers.applicationId })
    .from(offers)
    .where(
      and(
        inArray(
          offers.applicationId,
          rows.map((r) => r.applicationId!),
        ),
        inArray(offers.status, OPEN_OFFER_STATUSES as unknown as string[]),
      ),
    );
  const has_ = new Set(open.map((o) => o.a));
  return { ok: rows.filter((r) => !has_.has(r.applicationId!)), open: has_.size };
}

/** Bulk offers: a draft offer per shortlisted student, each submitted to the Phase 4 approval chain. HR still approves every one. */
export async function previewOffers(
  actor: Actor,
  driveId: string,
  raw: z.input<typeof OfferBatchInput>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  need(actor, "offers.manage");
  const d = await loadDrive(actor, driveId);
  const i = parseIn(OfferBatchInput, raw);
  const t = await offerTargets(actor, d, i.student_ids);
  const hash = previewHash(
    "offers",
    t.ok.map((s) => s.id),
    { d: i.designation, l: i.location, j: i.joining_date, t: i.template_id ?? null },
  );
  const out = {
    would_create: t.ok.length,
    already_have_open_offer: t.open,
    preview_hash: hash,
    note: "Each offer goes to the approval chain. HR approves, a person sends.",
  };
  if (opts.dryRun) return { dry_run: true, ...out };
  // pay is sensitive: the stored settings of this batch are encrypted, like the offers they will create
  const b = await newBatch(
    actor,
    d,
    "offers",
    hash,
    { enc: encryptText(JSON.stringify(i), `campus_offer_batch:${d.id}`) },
    { would_create: t.ok.length },
  );
  return { dry_run: false, batch_id: b.id, ...out };
}

export async function confirmOffers(
  actor: Actor,
  driveId: string,
  input: { batch_id: string; preview_hash: string },
  opts: { dryRun?: boolean; viaSession: boolean },
) {
  need(actor, "campus.manage");
  need(actor, "offers.manage");
  if (!opts.viaSession) throw E.forbidden("A person confirms offers in the Magnet app");
  const d = await loadDrive(actor, driveId);
  const b = await claimBatch(actor, d, "offers", input);
  const i = parseIn(
    OfferBatchInput,
    JSON.parse(decryptText((b.params as { enc: string }).enc, `campus_offer_batch:${d.id}`)),
  );
  const t = await offerTargets(actor, d, i.student_ids);
  const hash = previewHash(
    "offers",
    t.ok.map((s) => s.id),
    { d: i.designation, l: i.location, j: i.joining_date, t: i.template_id ?? null },
  );
  if (hash !== b.previewHash)
    throw E.conflict("Shortlist changed since the preview. Preview again.");
  if (opts.dryRun) return { dry_run: true, would_create: t.ok.length };
  if (!(await finish(actor, b.id, { created: 0 })).length) throw E.conflict("Already confirmed");
  let created = 0;
  const failed: { student_id: string; reason: string }[] = [];
  for (const s of t.ok) {
    try {
      const o: any = await createOffer(actor, {
        application_id: s.applicationId!,
        template_id: i.template_id ?? undefined,
        designation: i.designation,
        department: i.department,
        location: i.location,
        employment_type: i.employment_type,
        joining_date: i.joining_date,
        compensation: i.compensation,
      } as any);
      await submitOffer(actor, o.id);
      await actor.db
        .update(campusStudents)
        .set({ status: "offered" })
        .where(eq(campusStudents.id, s.id));
      created++;
    } catch (e) {
      failed.push({
        student_id: s.id,
        reason: e instanceof Error ? e.message : "could not create the offer",
      });
    }
  }
  await actor.db
    .update(campusBatches)
    .set({ counts: { created, failed: failed.length } })
    .where(eq(campusBatches.id, b.id));
  await audit(actor, "campus.offers_submitted", "campus_drive", d.id, undefined, {
    created,
    failed: failed.length,
  });
  await fire(actor, "campus.offers_submitted", { drive_id: d.id, created, failed: failed.length });
  return {
    dry_run: false,
    created,
    failed,
    next: "The offers wait for HR approval in the offer chain.",
  };
}

export async function listBatches(actor: Actor, driveId: string) {
  need(actor, "campus.view");
  const d = await loadDrive(actor, driveId);
  const rows = await actor.db.execute<Record<string, any>>(
    sql`select id, kind, status, counts, created_at, confirmed_at from campus_batches where drive_id = ${d.id} order by created_at desc limit 100`,
  );
  return {
    batches: [...rows].map((r) => ({
      id: r.id,
      kind: r.kind,
      status: r.status,
      counts: r.counts,
      created_at: new Date(r.created_at).toISOString(),
      confirmed_at: r.confirmed_at ? new Date(r.confirmed_at).toISOString() : null,
    })),
  };
}

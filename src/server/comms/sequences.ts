/**
 * Sequences: a few steps on email, WhatsApp or SMS with delays, started by a person or when an application enters a stage. They stop on a reply,
 * on a stage change, on an opt-out and when the application ends. A person writes and activates a sequence; every step uses an approved template.
 * The runner only queues messages: opt-out, consent, quiet hours and rate caps are applied by the same queue and sender as every other message.
 */
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import {
  applications,
  commsEnrollments,
  commsMessages,
  commsSequences,
  commsTemplates,
} from "../db/schema";
import { E, audit, fire, need, uuidOr404, type Actor } from "../ats/ctx";
import { emit } from "../webhooks/outbound";
import { CHANNELS, ts, type Channel } from "./common";
import { enqueueMessage } from "./queue";
import { buildVars, extractFields, renderText } from "./templates";
import { kickDispatch } from "./inbox";

const Step = z.object({
  channel: z.enum(CHANNELS),
  template_id: z.string().uuid(),
  delay_hours: z
    .number()
    .int()
    .min(0)
    .max(24 * 60),
});
export type Step = z.infer<typeof Step>;
const Trigger = z
  .object({
    stage_id: z.string().uuid().optional(),
    stage_name: z.string().trim().max(80).optional(),
    stage_kind: z.enum(["applied", "active", "offer", "hired"]).optional(),
    job_id: z.string().uuid().optional(),
  })
  .strict();
export const SequenceInput = z.object({
  name: z.string().trim().min(2).max(120),
  steps: z.array(Step).min(1).max(10),
  stop_on_reply: z.boolean().default(true),
  stop_on_stage_change: z.boolean().default(true),
  trigger: Trigger.default({}),
});
export type SequenceInput = z.input<typeof SequenceInput>;
export const SequencePatch = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  steps: z.array(Step).min(1).max(10).optional(),
  stop_on_reply: z.boolean().optional(),
  stop_on_stage_change: z.boolean().optional(),
  trigger: Trigger.optional(),
});

type Row = typeof commsSequences.$inferSelect;
export const sequenceView = (s: Row) => ({
  id: s.id,
  name: s.name,
  status: s.status,
  steps: s.steps as Step[],
  stop_on_reply: s.stopOnReply,
  stop_on_stage_change: s.stopOnStageChange,
  trigger: s.trigger,
  activated_at: s.activatedAt?.toISOString() ?? null,
  updated_at: s.updatedAt.toISOString(),
});

async function checkSteps(db: Db, workspaceId: string, steps: Step[], needApproved: boolean) {
  const ids = [...new Set(steps.map((s) => s.template_id))];
  const rows = await db
    .select()
    .from(commsTemplates)
    .where(and(eq(commsTemplates.workspaceId, workspaceId), inArray(commsTemplates.id, ids)));
  const by = new Map(rows.map((r) => [r.id, r]));
  steps.forEach((s, i) => {
    const t = by.get(s.template_id);
    if (!t) throw E.invalid(`Step ${i + 1}: no such template`);
    if (t.channel !== s.channel)
      throw E.invalid(`Step ${i + 1}: the template is for ${t.channel}, not ${s.channel}`);
    if (needApproved && t.status !== "approved")
      throw E.conflict(`Step ${i + 1}: the template "${t.name}" is not approved`);
  });
}

async function load(actor: Actor, id: string): Promise<Row> {
  uuidOr404(id, "sequence");
  const [s] = await actor.db
    .select()
    .from(commsSequences)
    .where(and(eq(commsSequences.id, id), eq(commsSequences.workspaceId, actor.workspaceId)));
  if (!s) throw E.notFound("No such sequence");
  return s;
}

export async function listSequences(actor: Actor) {
  need(actor, "comms.view");
  const rows = await actor.db
    .select()
    .from(commsSequences)
    .where(eq(commsSequences.workspaceId, actor.workspaceId))
    .orderBy(desc(commsSequences.updatedAt));
  const counts = (await actor.db.execute(sql`
    select sequence_id, status, count(*)::int n from comms_enrollments where workspace_id = ${actor.workspaceId} group by 1, 2`)) as unknown as {
    sequence_id: string;
    status: string;
    n: number;
  }[];
  return {
    sequences: rows.map((s) => ({
      ...sequenceView(s),
      enrollments: Object.fromEntries(
        counts.filter((c) => c.sequence_id === s.id).map((c) => [c.status, c.n]),
      ),
    })),
  };
}

export async function createSequence(
  actor: Actor,
  raw: SequenceInput,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "comms.manage");
  const input = SequenceInput.parse(raw);
  await checkSteps(actor.db, actor.workspaceId, input.steps, false);
  if (opts.dryRun) return { dry_run: true, would_create: input };
  const [row] = await actor.db
    .insert(commsSequences)
    .values({
      workspaceId: actor.workspaceId,
      name: input.name,
      steps: input.steps,
      stopOnReply: input.stop_on_reply,
      stopOnStageChange: input.stop_on_stage_change,
      trigger: input.trigger,
      createdBy: actor.userId,
    })
    .returning();
  await audit(actor, "comms.sequence_created", "comms_sequence", row.id, undefined, {
    name: row.name,
  });
  return sequenceView(row);
}

export async function updateSequence(
  actor: Actor,
  id: string,
  patch: z.infer<typeof SequencePatch>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "comms.manage");
  const s = await load(actor, id);
  if (s.status === "active") throw E.conflict("Pause the sequence before changing it");
  const steps = patch.steps ?? (s.steps as Step[]);
  await checkSteps(actor.db, actor.workspaceId, steps, false);
  if (opts.dryRun) return { dry_run: true };
  const [row] = await actor.db
    .update(commsSequences)
    .set({
      name: patch.name ?? s.name,
      steps,
      stopOnReply: patch.stop_on_reply ?? s.stopOnReply,
      stopOnStageChange: patch.stop_on_stage_change ?? s.stopOnStageChange,
      trigger: patch.trigger ?? s.trigger,
      // changed steps must be looked at again before it runs
      ...(patch.steps && s.status !== "draft"
        ? { status: "draft", activatedAt: null, activatedBy: null }
        : {}),
    })
    .where(eq(commsSequences.id, s.id))
    .returning();
  await audit(actor, "comms.sequence_updated", "comms_sequence", s.id);
  return sequenceView(row);
}

/** Only a signed-in person switches a sequence on. Every step needs an approved template. */
export async function setSequenceStatus(
  actor: Actor,
  id: string,
  status: "active" | "paused" | "archived",
  opts: { dryRun?: boolean; viaSession: boolean },
) {
  need(actor, "comms.manage");
  const s = await load(actor, id);
  if (status === "active") {
    if (!opts.viaSession) throw E.forbidden("A person switches a sequence on in the Magnet app");
    await checkSteps(actor.db, actor.workspaceId, s.steps as Step[], true);
  }
  if (opts.dryRun) return { dry_run: true, status_after: status };
  const [row] = await actor.db
    .update(commsSequences)
    .set({
      status,
      ...(status === "active" ? { activatedAt: new Date(), activatedBy: actor.userId } : {}),
    })
    .where(eq(commsSequences.id, s.id))
    .returning();
  if (status !== "active")
    await actor.db
      .update(commsEnrollments)
      .set({
        status: "stopped",
        stopReason: status === "paused" ? "sequence_paused" : "sequence_archived",
        nextRunAt: null,
      })
      .where(and(eq(commsEnrollments.sequenceId, s.id), eq(commsEnrollments.status, "active")));
  await audit(actor, `comms.sequence_${status}`, "comms_sequence", s.id);
  return sequenceView(row);
}

async function enrol(
  db: Db,
  seq: Row,
  p: {
    candidateId: string;
    applicationId?: string | null;
    stageId?: string | null;
    by?: string | null;
  },
) {
  const steps = seq.steps as Step[];
  const first = steps[0];
  const at = new Date(Date.now() + first.delay_hours * 3600_000);
  const r = await db
    .insert(commsEnrollments)
    .values({
      workspaceId: seq.workspaceId,
      sequenceId: seq.id,
      candidateId: p.candidateId,
      applicationId: p.applicationId ?? null,
      stageId: p.stageId ?? null,
      nextRunAt: at,
      enrolledBy: p.by ?? null,
    })
    .onConflictDoNothing()
    .returning();
  return r[0] ?? null;
}

export async function enrolCandidate(
  actor: Actor,
  sequenceId: string,
  p: { candidate_id: string; application_id?: string | null },
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "comms.send");
  const s = await load(actor, sequenceId);
  if (s.status !== "active") throw E.conflict("Switch the sequence on first");
  let stageId: string | null = null;
  if (p.application_id) {
    const [a] = await actor.db
      .select({ stageId: applications.stageId, candidateId: applications.candidateId })
      .from(applications)
      .where(
        and(eq(applications.id, p.application_id), eq(applications.workspaceId, actor.workspaceId)),
      );
    if (!a || a.candidateId !== p.candidate_id)
      throw E.invalid("That application is not this candidate's");
    stageId = a.stageId;
  }
  if (opts.dryRun)
    return {
      dry_run: true,
      first_step_at: new Date(
        Date.now() + (s.steps as Step[])[0].delay_hours * 3600_000,
      ).toISOString(),
    };
  const row = await enrol(actor.db, s, {
    candidateId: p.candidate_id,
    applicationId: p.application_id,
    stageId,
    by: actor.userId,
  });
  if (!row) throw E.conflict("This person is already in the sequence");
  await audit(actor, "comms.sequence_enrolled", "comms_sequence", s.id, undefined, {
    candidate_id: p.candidate_id,
  });
  await fire(actor, "comms.sequence_enrolled", { sequence_id: s.id, candidate_id: p.candidate_id });
  return { id: row.id, next_run_at: row.nextRunAt?.toISOString() };
}

export async function stopEnrollment(
  actor: Actor,
  enrollmentId: string,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "comms.send");
  uuidOr404(enrollmentId, "enrollment");
  const [e] = await actor.db
    .select()
    .from(commsEnrollments)
    .where(
      and(
        eq(commsEnrollments.id, enrollmentId),
        eq(commsEnrollments.workspaceId, actor.workspaceId),
      ),
    );
  if (!e) throw E.notFound("No such enrollment");
  if (opts.dryRun) return { dry_run: true };
  await stopMany(actor.db, [e.id], "stopped_by_person");
  return { id: e.id, status: "stopped" };
}

async function stopMany(db: Db, ids: string[], reason: string) {
  if (!ids.length) return;
  await db
    .update(commsEnrollments)
    .set({ status: "stopped", stopReason: reason, nextRunAt: null })
    .where(and(inArray(commsEnrollments.id, ids), eq(commsEnrollments.status, "active")));
  await db
    .update(commsMessages)
    .set({ status: "cancelled", cancelledReason: reason })
    .where(
      and(eq(commsMessages.status, "queued"), inArray(commsMessages.sequenceEnrollmentId, ids)),
    );
}

export async function listEnrollments(actor: Actor, sequenceId: string) {
  need(actor, "comms.view");
  const s = await load(actor, sequenceId);
  const rows = await actor.db
    .select()
    .from(commsEnrollments)
    .where(eq(commsEnrollments.sequenceId, s.id))
    .orderBy(desc(commsEnrollments.createdAt))
    .limit(200);
  return {
    enrollments: rows.map((e) => ({
      id: e.id,
      candidate_id: e.candidateId,
      application_id: e.applicationId,
      step: e.stepIndex,
      next_run_at: e.nextRunAt?.toISOString() ?? null,
      status: e.status,
      stop_reason: e.stopReason,
    })),
  };
}

/** Called when an application changes stage: stop sequences that stop on a stage change, start the ones triggered by the new stage. */
export async function onStageChanged(
  db: Db,
  workspaceId: string,
  p: {
    applicationId: string;
    candidateId: string;
    jobId: string;
    stageId: string;
    stageName: string;
    stageKind: string;
  },
) {
  const running = await db
    .select({ e: commsEnrollments })
    .from(commsEnrollments)
    .innerJoin(commsSequences, eq(commsSequences.id, commsEnrollments.sequenceId))
    .where(
      and(
        eq(commsEnrollments.workspaceId, workspaceId),
        eq(commsEnrollments.applicationId, p.applicationId),
        eq(commsEnrollments.status, "active"),
        eq(commsSequences.stopOnStageChange, true),
        ne(commsEnrollments.stageId, p.stageId),
      ),
    );
  await stopMany(
    db,
    running.map((r) => r.e.id),
    "stage_changed",
  );
  const seqs = await db
    .select()
    .from(commsSequences)
    .where(and(eq(commsSequences.workspaceId, workspaceId), eq(commsSequences.status, "active")));
  let started = 0;
  for (const s of seqs) {
    const t = s.trigger as {
      stage_id?: string;
      stage_name?: string;
      stage_kind?: string;
      job_id?: string;
    };
    if (!t.stage_id && !t.stage_name && !t.stage_kind) continue;
    if (t.stage_id && t.stage_id !== p.stageId) continue;
    if (t.stage_name && t.stage_name.toLowerCase() !== p.stageName.toLowerCase()) continue;
    if (t.stage_kind && t.stage_kind !== p.stageKind) continue;
    if (t.job_id && t.job_id !== p.jobId) continue;
    const row = await enrol(db, s, {
      candidateId: p.candidateId,
      applicationId: p.applicationId,
      stageId: p.stageId,
    });
    if (row) {
      started++;
      try {
        await emit(db, workspaceId, "comms.sequence_enrolled", {
          sequence_id: s.id,
          candidate_id: p.candidateId,
          application_id: p.applicationId,
        });
      } catch {
        /* the outbox logs it */
      }
    }
  }
  return { stopped: running.length, started };
}

export interface RunStats {
  due: number;
  queued: number;
  skipped: number;
  stopped: number;
  completed: number;
}

/** Moves due enrollments one step: checks the stop conditions, renders the approved template and queues the message. Safe on several workers. */
export async function runDueEnrollments(db: Db, now = new Date(), limit = 200): Promise<RunStats> {
  const stats: RunStats = { due: 0, queued: 0, skipped: 0, stopped: 0, completed: 0 };
  const claimed = (await db.execute(sql`
    update comms_enrollments set next_run_at = ${ts(new Date(now.getTime() + 5 * 60_000))}
    where id in (select id from comms_enrollments where status = 'active' and next_run_at <= ${ts(now)}
                 order by next_run_at limit ${limit} for update skip locked)
    returning id`)) as unknown as { id: string }[];
  if (!claimed.length) return stats;
  const rows = await db
    .select()
    .from(commsEnrollments)
    .where(
      inArray(
        commsEnrollments.id,
        claimed.map((c) => c.id),
      ),
    );
  stats.due = rows.length;
  for (const e of rows) {
    const [seq] = await db.select().from(commsSequences).where(eq(commsSequences.id, e.sequenceId));
    if (!seq || seq.status !== "active") {
      await stopMany(db, [e.id], "sequence_not_active");
      stats.stopped++;
      continue;
    }
    // the application must still be open, and (when asked) still in the stage it was enrolled at
    if (e.applicationId) {
      const [a] = await db
        .select({ status: applications.status, stageId: applications.stageId })
        .from(applications)
        .where(eq(applications.id, e.applicationId));
      if (!a || a.status !== "active") {
        await stopMany(db, [e.id], "application_closed");
        stats.stopped++;
        continue;
      }
      if (seq.stopOnStageChange && e.stageId && a.stageId !== e.stageId) {
        await stopMany(db, [e.id], "stage_changed");
        stats.stopped++;
        continue;
      }
    }
    const steps = seq.steps as Step[];
    const step = steps[e.stepIndex];
    if (!step) {
      await db
        .update(commsEnrollments)
        .set({ status: "completed", nextRunAt: null })
        .where(eq(commsEnrollments.id, e.id));
      stats.completed++;
      continue;
    }
    const [tpl] = await db
      .select()
      .from(commsTemplates)
      .where(eq(commsTemplates.id, step.template_id));
    if (!tpl || tpl.status !== "approved" || tpl.channel !== step.channel) {
      await stopMany(db, [e.id], "template_not_approved");
      stats.stopped++;
      continue;
    }
    const values = await buildVars(db, seq.workspaceId, {
      candidateId: e.candidateId,
      applicationId: e.applicationId,
      userId: seq.activatedBy,
    });
    const body = renderText(tpl.body, values);
    const subject = tpl.subject
      ? renderText(tpl.subject, values)
      : { text: null as string | null, missing: [] as string[] };
    const missing = [...body.missing, ...subject.missing];
    let outcome: "queued" | "skipped" | "stop_all" = "skipped";
    if (!missing.length) {
      const r = await enqueueMessage(db, seq.workspaceId, {
        candidateId: e.candidateId,
        channel: step.channel as Channel,
        purpose: tpl.category === "marketing" ? "marketing" : "outreach",
        subject: subject.text,
        body: body.text,
        vars: extractFields(tpl.body, tpl.subject).map((f) => values[f.name] ?? f.default ?? ""),
        language: tpl.language,
        templateId: tpl.id,
        applicationId: e.applicationId,
        sequenceEnrollmentId: e.id,
        idempotencyKey: `seq:${e.id}:${e.stepIndex}`,
        createdBy: seq.activatedBy,
        approvedBy: seq.activatedBy,
      });
      if (r.status === "queued") outcome = "queued";
      else if (r.reason === "opted_out" || r.reason === "do_not_contact") outcome = "stop_all";
    }
    if (outcome === "stop_all") {
      // opted out on this channel: a channel-only opt-out skips the step, an all-channel one ends the sequence. enqueueMessage reports both as opted_out, so look.
      const { isSuppressed } = await import("./consent");
      const anyLeft = await Promise.all(
        (CHANNELS as readonly Channel[]).map((c) =>
          isSuppressed(db, seq.workspaceId, { candidateId: e.candidateId, channel: c }),
        ),
      );
      if (anyLeft.every(Boolean)) {
        await stopMany(db, [e.id], "opted_out");
        stats.stopped++;
        continue;
      }
      outcome = "skipped";
    }
    if (outcome === "queued") stats.queued++;
    else stats.skipped++;
    const next = steps[e.stepIndex + 1];
    if (!next) {
      await db
        .update(commsEnrollments)
        .set({ status: "completed", stepIndex: e.stepIndex + 1, nextRunAt: null })
        .where(eq(commsEnrollments.id, e.id));
      stats.completed++;
    } else {
      await db
        .update(commsEnrollments)
        .set({
          stepIndex: e.stepIndex + 1,
          nextRunAt: new Date(now.getTime() + next.delay_hours * 3600_000),
        })
        .where(eq(commsEnrollments.id, e.id));
    }
  }
  if (stats.queued) await kickDispatch();
  return stats;
}

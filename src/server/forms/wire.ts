/**
 * What happens to a finished response: the answers become a candidate and (for a linked job) an application through the same door every
 * channel uses (submitApplication, intake pipeline), with the source and campaign from the hidden fields, extra consents recorded with the
 * exact words shown, other files attached to the person, knock-outs FLAGGED for a human (nobody is rejected or told), and a booked time
 * through the interview slot engine. Never throws: the response is already saved, so a problem here is written on the response for a person.
 */
import { and, eq, ilike } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  applicationAttribution,
  applicationEvents,
  applications,
  candidateFiles,
  consentTexts,
  consents,
  formFiles,
  jobs,
  sources,
} from "../db/schema";
import { publicWhere } from "../careers/jobs";
import { submitApplication } from "../intake/ingest";
import { getStorage } from "../intake/storage";
import { candidateActor, createInterview } from "../interviews/service";
import { emit } from "../webhooks/outbound";
import { log } from "../log";
import { writeAudit } from "../services/audit";
import { LINK_CHANNELS } from "@/lib/careers";
import { allQuestions, type Walk } from "@/lib/forms/logic";
import type { Answers, FormDefinition, FormSettings, MapsTo, Question } from "@/lib/forms/types";
import type { FormRow } from "./common";

export interface WireInput {
  form: FormRow;
  settings: FormSettings;
  def: FormDefinition;
  versionId: string;
  responseId: string;
  answers: Answers;
  walk: Walk;
  hidden: Record<string, string>;
}
export interface WireResult {
  candidateId: string | null;
  applicationId: string | null;
  note: string;
}

const str = (v: unknown, max: number): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined;
const numOf = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v)
    ? v
    : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))
      ? Number(v)
      : undefined;

function mapped(def: FormDefinition, answers: Answers, key: MapsTo): unknown {
  const q = allQuestions(def).find((x) => x.mapsTo === key && answers[x.id] !== undefined);
  return q ? answers[q.id] : undefined;
}
function contactPart(def: FormDefinition, answers: Answers, part: string): string | undefined {
  for (const q of allQuestions(def)) {
    if (q.type !== "contact") continue;
    const v = answers[q.id] as Record<string, unknown> | undefined;
    const s = str(v?.[part], 200);
    if (s) return s;
  }
  return undefined;
}
function typed(def: FormDefinition, answers: Answers, type: Question["type"]): string | undefined {
  const q = allQuestions(def).find((x) => x.type === type && typeof answers[x.id] === "string");
  return q ? (answers[q.id] as string) : undefined;
}

/** Plain text of one answer for the application's answer list (the reader sees it as untrusted text). */
export function answerText(q: Question, v: unknown): string {
  if (v === undefined || v === null) return "";
  const label = (id: string) =>
    q.options?.find((o) => o.id === id)?.label ?? id.replace(/^other:/, "");
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "string") return q.options?.length ? label(v) : v;
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) {
    if (v.every((x) => typeof x === "string"))
      return (v as string[]).map(q.options?.length ? label : (x) => x).join(", ");
    return v
      .map((x) =>
        x && typeof x === "object" && "name" in x ? String((x as { name: unknown }).name) : "",
      )
      .filter(Boolean)
      .join(", ");
  }
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (q.type === "matrix")
      return Object.entries(o)
        .map(
          ([r, c]) =>
            `${q.rows?.find((x) => x.id === r)?.label ?? r}: ${(Array.isArray(c) ? c : [c]).map((x) => q.columns?.find((k) => k.id === x)?.label ?? x).join("/")}`,
        )
        .join("; ");
    if (q.type === "signature") return str(o.typed, 120) ? `Signed: ${o.typed}` : "Signed";
    if (q.type === "booking") return `Requested time: ${String(o.startsAt)}`;
    return Object.values(o)
      .filter((x) => typeof x === "string" || typeof x === "number")
      .join(", ");
  }
  return "";
}

async function sourceId(
  db: Db,
  workspaceId: string,
  key: string,
): Promise<{ id: string | null; key: string }> {
  const known = LINK_CHANNELS.find((c) => c.key === key);
  const useKey = known ? key : "form";
  const [s] = await db
    .select()
    .from(sources)
    .where(and(eq(sources.workspaceId, workspaceId), eq(sources.key, useKey)));
  if (s) return { id: s.active ? s.id : null, key: useKey };
  const [c] = await db
    .insert(sources)
    .values({
      workspaceId,
      key: useKey,
      name: known?.name ?? "Magnet Form",
      kind: known?.kind ?? "form",
    })
    .onConflictDoNothing()
    .returning();
  if (c) return { id: c.id, key: useKey };
  const [again] = await db
    .select()
    .from(sources)
    .where(and(eq(sources.workspaceId, workspaceId), eq(sources.key, useKey)));
  return { id: again?.id ?? null, key: useKey };
}

async function resolveJob(
  db: Db,
  workspaceId: string,
  settings: FormSettings,
  hidden: Record<string, string>,
) {
  if (settings.jobId) {
    const [j] = await db
      .select()
      .from(jobs)
      .where(
        and(
          eq(jobs.id, settings.jobId),
          eq(jobs.workspaceId, workspaceId),
          eq(jobs.status, "open"),
          eq(jobs.isTemplate, false),
        ),
      );
    return j ?? null;
  }
  if (hidden.job) {
    const [j] = await db
      .select()
      .from(jobs)
      .where(and(publicWhere(workspaceId), ilike(jobs.code, hidden.job.replace(/[%_\\]/g, ""))));
    return j ?? null;
  }
  return null;
}

export async function wireResponse(db: Db, w: WireInput): Promise<WireResult> {
  const { form, settings, def, answers, hidden } = w;
  const none = (note: string): WireResult => ({ candidateId: null, applicationId: null, note });
  try {
    if (settings.wiring === "none") return none("answers only");
    const qs = allQuestions(def);
    const processing = qs.find((q) => q.type === "legal" && q.consent?.purpose === "processing");
    if (!processing || answers[processing.id] !== true)
      return none("no consent to keep the details: answers stay on the form only");

    const first = contactPart(def, answers, "first_name");
    const last = contactPart(def, answers, "last_name");
    const fullName =
      str(mapped(def, answers, "full_name"), 120) ??
      ([first, last].filter(Boolean).join(" ") || contactPart(def, answers, "name"));
    const email =
      str(mapped(def, answers, "email"), 200) ??
      typed(def, answers, "email") ??
      contactPart(def, answers, "email");
    const phone =
      str(mapped(def, answers, "phone"), 30) ??
      typed(def, answers, "phone") ??
      contactPart(def, answers, "phone");
    if (!fullName || (!email && !phone)) return none("needs a name and an email or phone number");

    const job =
      settings.wiring === "application"
        ? await resolveJob(db, form.workspaceId, settings, hidden)
        : null;
    const src = await sourceId(db, form.workspaceId, hidden.source ?? "form");
    const campaign = hidden.campaign ?? settings.campaign ?? null;

    // the exact words the person agreed to, kept per form version and question
    const verOf = (qid: string) => `form-${w.versionId.slice(-8)}-${qid}`.slice(0, 60);
    const legal = qs.filter((q) => q.type === "legal" && q.consent && answers[q.id] === true);
    for (const q of legal)
      await db
        .insert(consentTexts)
        .values({
          workspaceId: form.workspaceId,
          purpose: q.consent!.purpose === "terms" ? "terms" : q.consent!.purpose,
          version: verOf(q.id),
          body: q.consent!.text,
        })
        .onConflictDoNothing();

    // the resume, when the form has one
    let resume: { filename: string; bytes: Uint8Array } | null = null;
    const resumeQ = qs.find((q) => q.mapsTo === "resume" && Array.isArray(answers[q.id]));
    const fileRows = await db
      .select()
      .from(formFiles)
      .where(eq(formFiles.responseId, w.responseId));
    if (resumeQ) {
      const ref = (answers[resumeQ.id] as { id: string }[])[0];
      const fr = fileRows.find((x) => x.id === ref?.id);
      if (fr)
        resume = {
          filename: fr.name,
          bytes: new Uint8Array(await getStorage().get(fr.storageKey)),
        };
    }

    const answerList = qs
      .filter(
        (q) =>
          q.type !== "legal" &&
          q.type !== "statement" &&
          q.type !== "group" &&
          !["file_upload", "video_answer", "audio_answer", "signature"].includes(q.type) &&
          answers[q.id] !== undefined,
      )
      .map((q) => ({
        question: q.title.slice(0, 300),
        answer: answerText(q, answers[q.id]).slice(0, 2000),
      }));
    const res = await submitApplication({
      workspaceId: form.workspaceId,
      sourceKey: src.key,
      jobId: job?.id ?? null,
      poolId: settings.poolId,
      resume,
      fields: {
        fullName,
        email,
        phone,
        city: str(mapped(def, answers, "city"), 80),
        linkedin:
          str((mapped(def, answers, "linkedin") as string) ?? undefined, 300) ??
          (qs.some((q) => q.type === "linkedin_import")
            ? str(
                (answers[qs.find((q) => q.type === "linkedin_import")!.id] as { url?: string })
                  ?.url,
                300,
              )
            : undefined),
        currentCompany: str(mapped(def, answers, "current_company"), 160),
        currentTitle: str(mapped(def, answers, "current_title"), 160),
        experienceYears: numOf(mapped(def, answers, "experience_years")),
        noticePeriodDays: numOf(mapped(def, answers, "notice_period_days")),
        currentCtc: numOf(mapped(def, answers, "current_ctc")),
        expectedCtc: numOf(mapped(def, answers, "expected_ctc")),
      },
      coverNote: str(mapped(def, answers, "cover_note"), 4000),
      answers: answerList,
      consent: { given: true, channel: "magnet_form", textVersion: verOf(processing.id) },
      idempotencyKey: `form:${w.responseId}`,
      processNow: true,
    });
    if (!res.ok) return none(res.error);
    const { candidateId, applicationId } = res;
    if (!candidateId)
      return { candidateId: null, applicationId: null, note: "saved for review in Intake" };

    // extra consents with their exact words
    for (const q of legal) {
      const p = q.consent!.purpose;
      if (p === "processing") continue;
      await db.insert(consents).values({
        workspaceId: form.workspaceId,
        candidateId,
        purpose: p,
        channel: "magnet_form",
        given: true,
        givenAt: new Date(),
        textVersion: verOf(q.id),
        source: `form:${form.slug}`,
      });
    }

    // other files stay with the person
    const used = new Set(
      resumeQ && Array.isArray(answers[resumeQ.id])
        ? (answers[resumeQ.id] as { id: string }[]).map((x) => x.id)
        : [],
    );
    for (const fr of fileRows) {
      if (used.has(fr.id) || fr.candidateFileId) continue;
      const inAnswer = JSON.stringify(answers).includes(fr.id);
      if (!inAnswer) continue;
      const [cf] = await db
        .insert(candidateFiles)
        .values({
          workspaceId: form.workspaceId,
          candidateId,
          kind: fr.kind === "file" ? "other" : fr.kind,
          originalName: fr.name,
          mime: fr.mime,
          sizeBytes: fr.sizeBytes,
          sha256: fr.sha256,
          storage: getStorage().kind,
          storageKey: fr.storageKey,
          parseStatus: "skipped",
          isCurrent: false,
        })
        .returning({ id: candidateFiles.id });
      await db.update(formFiles).set({ candidateFileId: cf.id }).where(eq(formFiles.id, fr.id));
    }

    let note = job ? "application created" : "candidate saved (no job linked)";
    if (applicationId) {
      await db
        .insert(applicationAttribution)
        .values({
          workspaceId: form.workspaceId,
          applicationId,
          sourceKey: src.key,
          campaign,
          referrer: hidden.referrer ?? null,
        })
        .onConflictDoNothing();
      if (src.id)
        await db
          .update(applications)
          .set({ sourceId: src.id })
          .where(eq(applications.id, applicationId));
      await db.insert(applicationEvents).values({
        workspaceId: form.workspaceId,
        candidateId,
        applicationId,
        jobId: job?.id ?? null,
        type: "form_submitted",
        actorLabel: `form ${form.slug}`,
        data: {
          form_id: form.id,
          response_id: w.responseId,
          score: w.walk.score,
          drive_id: settings.driveId,
          campaign,
        },
      });
      if (w.walk.knockedOut.length) {
        await db
          .update(applications)
          .set({ knockedOut: true })
          .where(eq(applications.id, applicationId));
        await db.insert(applicationEvents).values({
          workspaceId: form.workspaceId,
          candidateId,
          applicationId,
          jobId: job?.id ?? null,
          type: "knockout_flagged",
          actorLabel: `form ${form.slug}`,
          data: {
            question_ids: w.walk.knockedOut,
            note: "Flagged for a person to look at. Nothing was rejected.",
          },
        });
      }
      // calendar booking: a chosen time becomes an interview through the slot engine
      const bq = qs.find((q) => q.type === "booking" && q.booking && answers[q.id]);
      if (bq?.booking) {
        const startsAt = (answers[bq.id] as { startsAt: string }).startsAt;
        try {
          const actor = candidateActor(db, form.workspaceId);
          await createInterview(actor, {
            application_id: applicationId,
            type: bq.booking.type === "phone" ? "phone_screen" : bq.booking.type,
            duration_min: bq.booking.durationMin,
            participants: bq.booking.interviewerIds.map((user_id) => ({
              user_id,
              role: "panelist" as const,
              scores: true,
            })),
            mode: "fixed",
            start: startsAt,
            provider: "manual",
            idempotency_key: `form-booking:${w.responseId}`,
            title: `Screening call (${form.name})`.slice(0, 200),
          });
          note += "; interview booked";
        } catch (e) {
          note += `; the chosen time could not be booked (${e instanceof Error ? e.message : "error"})`;
        }
      }
    }
    if (w.walk.knockedOut.length) {
      await emit(db, form.workspaceId, "form.knocked_out", {
        form_id: form.id,
        slug: form.slug,
        response_id: w.responseId,
        candidate_id: candidateId,
        application_id: applicationId,
        question_ids: w.walk.knockedOut,
      }).catch(() => undefined);
    }
    return { candidateId, applicationId, note };
  } catch (e) {
    log.warn("form wiring failed", {
      form: form.slug,
      error: e instanceof Error ? e.message : String(e),
    });
    await writeAudit(db, {
      workspaceId: form.workspaceId,
      actorLabel: `form ${form.slug}`,
      action: "forms.wiring_failed",
      entityType: "form_response",
      entityId: w.responseId,
      after: { error: e instanceof Error ? e.message.slice(0, 300) : "error" },
    }).catch(() => undefined);
    return none(
      `could not create the candidate: ${e instanceof Error ? e.message.slice(0, 200) : "error"}`,
    );
  }
}

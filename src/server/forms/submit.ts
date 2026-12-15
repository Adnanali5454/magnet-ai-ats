/** Finishing a form (public). Validates everything again on the server, then saves the completed response and wires it (wire.ts). */
import { and, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { AtsError, E, isUniqueViolation } from "../ats/ctx";
import { blindIndex, encField } from "../ats/pii";
import type { Db } from "../db/client";
import { uuidv7 } from "../db/id";
import { formFiles, formResponses, formVersions } from "../db/schema";
import { captchaRequired, getCaptchaVerifier, hit } from "../careers/guards";
import { computeSlots } from "../interviews/service";
import { emit } from "../webhooks/outbound";
import { log } from "../log";
import { writeAudit } from "../services/audit";
import {
  allQuestions,
  clampScore,
  cleanText,
  sanitiseAnswers,
  type AnswerProblem,
} from "@/lib/forms/logic";
import type { Answers, FormDefinition } from "@/lib/forms/types";
import {
  minMsPerAnswer,
  TOKEN_SHAPE,
  formsLimits,
  parseSettings,
  readDefinition,
  readStamp,
  resumeToken,
  sha256,
} from "./common";
import {
  SaveInput,
  aadAnswers,
  cleanHidden,
  deviceOf,
  emailOf,
  findForm,
  ipAllows,
  ipHash,
  pickVariant,
  variantFromCtx,
  readAnswers,
  stateOf,
  type PublicCtx,
} from "./public";
import { wireResponse } from "./wire";

export const SubmitInput = SaveInput.extend({ captchaToken: z.string().max(4000).optional() });

async function captchaOk(enabled: boolean, token: string | undefined, ip: string | null) {
  const v = getCaptchaVerifier();
  if (!enabled || !v || !captchaRequired()) return true;
  if (!token) return false;
  try {
    return await v.verify(token, ip);
  } catch {
    return false;
  }
}

async function checkFiles(
  db: Db,
  responseId: string,
  def: FormDefinition,
  answers: Answers,
  ids: string[],
): Promise<AnswerProblem[]> {
  const rows = await db.select().from(formFiles).where(eq(formFiles.responseId, responseId));
  const out: AnswerProblem[] = [];
  for (const q of allQuestions(def)) {
    if (!ids.includes(q.id)) continue;
    const v = answers[q.id];
    const refs =
      q.type === "signature"
        ? [(v as { fileId?: string } | undefined)?.fileId]
        : Array.isArray(v)
          ? (v as { id?: string }[]).map((x) => x.id)
          : [];
    if (!["file_upload", "video_answer", "audio_answer", "signature"].includes(q.type)) continue;
    for (const r of refs)
      if (r && !rows.some((x) => x.id === r && x.questionId === q.id))
        out.push({ id: q.id, error: "That file could not be found. Add it again." });
  }
  return out;
}

export async function submitResponse(db: Db, slug: string, raw: unknown, ctx: PublicCtx) {
  const L = formsLimits();
  const parsed = SubmitInput.safeParse(raw);
  if (!parsed.success) throw E.invalid("That could not be sent. Please reload the page.");
  const body = parsed.data;
  const f = await findForm(db, slug);
  const s = parseSettings(f.settings);

  let row = null as typeof formResponses.$inferSelect | null;
  if (body.token) {
    if (!TOKEN_SHAPE.test(body.token))
      throw new AtsError(404, "not_found", "This link is not valid. Start the form again.");
    [row] = await db
      .select()
      .from(formResponses)
      .where(and(eq(formResponses.formId, f.id), eq(formResponses.tokenHash, sha256(body.token))));
    if (!row) throw new AtsError(404, "not_found", "This link is not valid. Start the form again.");
  }
  // sending the same finished form again is safe: the first result is returned
  if (row?.status === "completed")
    return { ok: true as const, ending: row.endingId, reference: ref(row.id), repeated: true };

  const version = row
    ? (await db.select().from(formVersions).where(eq(formVersions.id, row.versionId)))[0]
    : (await pickVariant(db, f, s, variantFromCtx(f.slug, ctx))).version;
  const def = readDefinition(version.definition);
  const defaultEnding = def.endings.find((e) => !e.when)?.id ?? def.endings[0].id;
  // a robot fills the hidden field: say thanks, save nothing
  if (body.website && cleanText(body.website, 200))
    return { ok: true as const, ending: defaultEnding, reference: "SPAM0000" };

  if ((await stateOf(db, f, s)) !== "open") throw new AtsError(410, "closed", s.closedMessage);
  if (!ipAllows("submit", ctx, L.submitPerIp, L.windowMs))
    throw new AtsError(
      429,
      "rate_limited",
      "Too many forms sent from this connection. Please try again in a few minutes.",
    );
  if (!(await captchaOk(s.captcha, body.captchaToken, ctx.ip)))
    throw new AtsError(400, "captcha", "Please complete the check and send again.");

  const hidden = row
    ? ((row.hidden ?? {}) as Record<string, string>)
    : cleanHidden(def, body.hidden);
  const saved = row ? readAnswers(row) : {};
  const san = sanitiseAnswers(def, { ...saved, ...body.answers }, hidden, true);
  const problems: AnswerProblem[] = [...san.problems];
  if (!san.walk.complete || !san.walk.ending) {
    if (!problems.length)
      problems.push({ id: san.walk.stoppedAt ?? "", error: "This question needs an answer." });
  }
  const id = row?.id ?? uuidv7();
  if (!problems.length) {
    problems.push(...(await checkFiles(db, id, def, san.answers, san.walk.counted)));
    const bq = allQuestions(def).find(
      (q) => q.type === "booking" && san.answers[q.id] && san.walk.counted.includes(q.id),
    );
    if (bq?.booking) {
      const start = (san.answers[bq.id] as { startsAt: string }).startsAt;
      const r = await computeSlots(
        db,
        f.workspaceId,
        {
          duration_min: bq.booking.durationMin,
          participants: bq.booking.interviewerIds,
          to: new Date(Date.now() + bq.booking.daysAhead * 86_400_000).toISOString(),
          limit: 400,
        },
        { failClosed: true },
      );
      if (!r.slots.some((x) => x.starts_at === start))
        problems.push({ id: bq.id, error: "That time was just taken. Pick another." });
    }
  }
  if (problems.length)
    throw new AtsError(422, "invalid_request", problems[0].error, {
      problems,
      field: problems[0].id,
    });

  const email = emailOf(def, san.answers);
  const emailIdx = email ? blindIndex("email", email) : null;
  if (email && !hit(`forms:submit:email:${emailIdx}`, L.submitPerEmail, L.windowMs))
    throw new AtsError(
      429,
      "rate_limited",
      "Too many tries with this email address. Please try again in a few minutes.",
      { field: "email" },
    );
  const now = new Date();
  const answered = Object.keys(san.answers).length;
  // time spent: the saved response knows when it started; a single POST is timed by the signed stamp set when the page was opened
  const startedMs = row ? row.startedAt.getTime() : readStamp(f.slug, ctx.cookie);
  const duration = startedMs === null ? null : Math.max(0, now.getTime() - startedMs);
  // far too fast for a person (a script posting a long form): kept for review, never wired. A POST that never opened the page counts too.
  const spam =
    answered >= 3 &&
    (row ? row.saveCount >= 1 && duration !== null : true) &&
    (duration === null ? minMsPerAnswer() > 0 : duration < answered * minMsPerAnswer());
  const w = san.walk;
  const dedupeKey = s.dedupe === "email" && emailIdx && !spam ? emailIdx : null;
  const common = {
    answersEnc: encField(JSON.stringify(san.answers), aadAnswers(id)),
    answeredCount: answered,
    emailIdx,
    score: String(Math.round(clampScore(w.score) * 100) / 100),
    maxScore: String(Math.round(clampScore(w.maxScore) * 100) / 100),
    endingId: w.ending!.id,
    knockedOut: w.knockedOut,
    completedAt: now,
    lastSavedAt: now,
    durationMs: duration === null ? null : Math.min(duration, 2_147_483_000),
    source: hidden.source ?? null,
    campaign: hidden.campaign ?? null,
  };
  // One database transaction decides: the response limit holds even for simultaneous sends, only the first writer moves a partial response
  // to completed, and a second response for an email the form already has is parked for a person (never wired, never refused).
  type Outcome = {
    status: "completed" | "spam" | "review";
    repeated?: typeof formResponses.$inferSelect;
  };
  const persist = async (parked: boolean): Promise<Outcome> =>
    db.transaction(async (tx) => {
      if (s.responseLimit) {
        await tx.execute(sql`select id from forms where id = ${f.id} for update`);
        const [c] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(formResponses)
          .where(and(eq(formResponses.formId, f.id), eq(formResponses.status, "completed")));
        if ((c?.n ?? 0) >= s.responseLimit) throw new AtsError(410, "closed", s.closedMessage);
      }
      let status: Outcome["status"] = spam ? "spam" : "completed";
      let key = dedupeKey;
      if (!spam && key && !parked) {
        const [dupe] = await tx
          .select({ id: formResponses.id })
          .from(formResponses)
          .where(
            and(
              eq(formResponses.formId, f.id),
              eq(formResponses.dedupeKey, key),
              eq(formResponses.status, "completed"),
              row ? ne(formResponses.id, row.id) : sql`true`,
            ),
          )
          .limit(1);
        if (dupe) parked = true;
      }
      if (parked) {
        status = "review";
        key = null;
      }
      const values = { ...common, status, dedupeKey: key };
      if (row) {
        const moved = await tx
          .update(formResponses)
          .set(values)
          .where(and(eq(formResponses.id, row.id), eq(formResponses.status, "partial")))
          .returning({ id: formResponses.id });
        if (!moved.length) {
          const [now2] = await tx.select().from(formResponses).where(eq(formResponses.id, row.id));
          if (now2 && now2.status !== "partial")
            return { status: now2.status as Outcome["status"], repeated: now2 };
          throw E.conflict("This response could not be saved. Please reload the page.");
        }
      } else {
        await tx.insert(formResponses).values({
          id,
          workspaceId: f.workspaceId,
          formId: f.id,
          versionId: version.id,
          variant: version.variant,
          tokenHash: sha256(resumeToken(id)),
          hidden,
          device: deviceOf(ctx.ua),
          ipHash: ipHash(ctx),
          visited: w.path,
          saveCount: 0,
          ...values,
        });
      }
      return { status };
    });
  let outcome: Outcome;
  try {
    outcome = await persist(false);
  } catch (e) {
    if (!isUniqueViolation(e, "form_responses_dedupe_uq")) throw e;
    outcome = await persist(true);
  }
  if (outcome.repeated)
    return {
      ok: true as const,
      ending: outcome.repeated.endingId,
      reference: ref(id),
      repeated: true,
    };
  const spamOrParked = outcome.status !== "completed";
  if (outcome.status === "review") {
    await writeAudit(db, {
      workspaceId: f.workspaceId,
      actorLabel: "public form",
      action: "forms.response_parked",
      entityType: "form",
      entityId: f.id,
      after: { response_id: id, reason: "another response from this email address already exists" },
    }).catch(() => undefined);
  }
  const out = {
    ok: true as const,
    ending: w.ending!.id,
    reference: ref(id),
    score: w.ending!.showScore ? Math.round(w.score * 100) / 100 : undefined,
    maxScore: w.ending!.showScore ? Math.round(w.maxScore * 100) / 100 : undefined,
  };
  if (spamOrParked) return out;

  const wired = await wireResponse(db, {
    form: f,
    settings: s,
    def,
    versionId: version.id,
    responseId: id,
    answers: san.answers,
    walk: w,
    hidden,
  });
  await db
    .update(formResponses)
    .set({
      candidateId: wired.candidateId,
      applicationId: wired.applicationId,
      wiring: wired.note.slice(0, 300),
    })
    .where(eq(formResponses.id, id));
  try {
    await emit(db, f.workspaceId, "form.submitted", {
      form_id: f.id,
      slug: f.slug,
      response_id: id,
      variant: version.variant,
      candidate_id: wired.candidateId,
      application_id: wired.applicationId,
      source: hidden.source ?? null,
      campaign: hidden.campaign ?? s.campaign,
      drive_id: s.driveId,
      score: Math.round(w.score * 100) / 100,
      ending: w.ending!.id,
      knocked_out: w.knockedOut.length,
    });
  } catch (e) {
    log.warn("form.submitted webhook failed", { error: String(e) });
  }
  return out;
}
const ref = (id: string) => id.replace(/-/g, "").slice(-8).toUpperCase();

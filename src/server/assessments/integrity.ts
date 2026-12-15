/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Light integrity signals (plan 7.15), only for tests that switched monitoring on and candidates who accepted the notice.
 * Everything here is a SIGNAL for a person to read. Nothing fails a candidate, lowers a score or blocks a stage move.
 * Collected: tab switches and focus loss, paste/copy events (lengths only, never the text), time per question, hashed IP and device,
 * optional webcam snapshots (consent, 30 days), answer similarity across candidates, a rough "reads like generated text" signal.
 */
import { and, desc, eq, inArray, lt, ne, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  assessmentAttempts,
  attemptAnswers,
  integrityEvents,
  integritySnapshots,
  questionVersions,
} from "../db/schema";
import { scanText } from "../intake/security";
import { aiWrittenSignal, codeSimilarity, similarity, type IntegrityFlag } from "@/lib/assessments";

export const SIMILARITY_TEXT = 0.8;
export const SIMILARITY_CODE = 0.85;
const MIN_WORDS = 25;

export async function computeFlags(db: Db, attemptId: string): Promise<IntegrityFlag[]> {
  const [at] = await db
    .select()
    .from(assessmentAttempts)
    .where(eq(assessmentAttempts.id, attemptId));
  if (!at) return [];
  const flags: IntegrityFlag[] = [];
  const answers = await db
    .select()
    .from(attemptAnswers)
    .where(eq(attemptAnswers.attemptId, attemptId));
  const vers = await db
    .select({
      id: questionVersions.questionId,
      version: questionVersions.version,
      type: questionVersions.type,
    })
    .from(questionVersions)
    .where(
      inArray(
        questionVersions.questionId,
        answers.map((a) => a.questionId),
      ),
    );
  const typeOf = new Map(vers.map((v) => [`${v.id}:${v.version}`, v.type]));
  const consented = !!(at.consent as any)?.integrity;

  if (consented) {
    const ev = await db
      .select()
      .from(integrityEvents)
      .where(eq(integrityEvents.attemptId, attemptId));
    const count = (t: string) => ev.filter((e) => e.type === t).length;
    const away = count("hidden") + count("blur");
    if (away >= 8)
      flags.push({
        key: "tab_switches",
        severity: "warn",
        label: "Left the test window often",
        detail: `${away} times (switching tabs or windows)`,
      });
    else if (away >= 2)
      flags.push({
        key: "tab_switches",
        severity: "info",
        label: "Left the test window",
        detail: `${away} times`,
      });
    const pastes = ev.filter((e) => e.type === "paste");
    const big = pastes.filter((e) => Number((e.data as any)?.length ?? 0) >= 200);
    if (big.length)
      flags.push({
        key: "large_paste",
        severity: "warn",
        label: "Pasted long text",
        detail: `${big.length} paste(s) of 200 or more characters`,
      });
    else if (pastes.length >= 3)
      flags.push({
        key: "paste",
        severity: "info",
        label: "Pasted text",
        detail: `${pastes.length} paste event(s)`,
      });
    if (count("fullscreen_exit"))
      flags.push({
        key: "fullscreen_exit",
        severity: "info",
        label: "Left full screen",
        detail: `${count("fullscreen_exit")} time(s)`,
      });
    if (count("ip_change"))
      flags.push({
        key: "network_change",
        severity: "info",
        label: "Network changed during the test",
        detail: "The connection moved to a different network. This can be normal on mobile data.",
      });
    const snaps = await db
      .select({ face: integritySnapshots.facePresent, faces: integritySnapshots.faces })
      .from(integritySnapshots)
      .where(eq(integritySnapshots.attemptId, attemptId));
    const checked = snaps.filter((s) => s.face != null);
    if (checked.length >= 3) {
      const missing = checked.filter((s) => s.face === false).length;
      if (missing / checked.length >= 0.3)
        flags.push({
          key: "face_missing",
          severity: "warn",
          label: "No face in many snapshots",
          detail: `${missing} of ${checked.length} snapshots. Cameras, light and angle cause this too.`,
        });
      const many = checked.filter((s) => (s.faces ?? 0) > 1).length;
      if (many)
        flags.push({
          key: "many_faces",
          severity: "info",
          label: "More than one face seen",
          detail: `${many} snapshot(s)`,
        });
    }
    // very fast answers to long questions
    const fast = answers.filter((a) => {
      const t = typeOf.get(`${a.questionId}:${a.questionVersion}`);
      const text = (a.answer as any)?.text;
      return (
        (t === "long_answer" || t === "case_study") &&
        typeof text === "string" &&
        text.split(/\s+/).length >= 80 &&
        a.timeSpentMs > 0 &&
        a.timeSpentMs < 20_000
      );
    });
    if (fast.length)
      flags.push({
        key: "fast_answers",
        severity: "info",
        label: "Long answers written very fast",
        detail: `${fast.length} answer(s) of 80+ words in under 20 seconds`,
      });
  }

  // similarity with other candidates of the same test (text and code)
  const similar: { question: string; other: string; score: number }[] = [];
  for (const a of answers) {
    const t = typeOf.get(`${a.questionId}:${a.questionVersion}`);
    const isCode = t === "coding";
    const mine: string = isCode
      ? ((a.answer as any)?.source ?? "")
      : ((a.answer as any)?.text ?? "");
    if (!["short_answer", "long_answer", "case_study", "coding"].includes(t ?? "")) continue;
    if (isCode ? mine.length < 60 : mine.split(/\s+/).filter(Boolean).length < MIN_WORDS) continue;
    const others = await db
      .select({ attemptId: attemptAnswers.attemptId, answer: attemptAnswers.answer })
      .from(attemptAnswers)
      .innerJoin(assessmentAttempts, eq(assessmentAttempts.id, attemptAnswers.attemptId))
      .where(
        and(
          eq(attemptAnswers.questionId, a.questionId),
          ne(attemptAnswers.attemptId, attemptId),
          eq(assessmentAttempts.assessmentId, at.assessmentId),
          ne(assessmentAttempts.status, "in_progress"),
        ),
      )
      .orderBy(desc(attemptAnswers.updatedAt))
      .limit(400);
    for (const o of others) {
      const theirs: string = isCode
        ? ((o.answer as any)?.source ?? "")
        : ((o.answer as any)?.text ?? "");
      if (!theirs) continue;
      const s = isCode ? codeSimilarity(mine, theirs) : similarity(mine, theirs);
      if (s >= (isCode ? SIMILARITY_CODE : SIMILARITY_TEXT))
        similar.push({
          question: a.questionId,
          other: o.attemptId,
          score: Math.round(s * 100) / 100,
        });
    }
  }
  if (similar.length) {
    const others = new Set(similar.map((s) => s.other)).size;
    flags.push({
      key: "similar_answers",
      severity: "warn",
      label: "Very similar to other candidates",
      detail: `${similar.length} answer(s) match ${others} other attempt(s) (top similarity ${Math.round(Math.max(...similar.map((s) => s.score)) * 100)}%). Open the review to compare.`,
    });
  }

  // reads like generated text (a signal, never proof) and instruction-like text inside answers
  const pastedQ = new Set<string>();
  if (consented) {
    const pe = await db
      .select({
        q: integrityEvents.questionId,
        len: sql<number>`coalesce((data->>'length')::numeric,0)`,
      })
      .from(integrityEvents)
      .where(and(eq(integrityEvents.attemptId, attemptId), eq(integrityEvents.type, "paste")));
    for (const p of pe) if (p.q && Number(p.len) >= 120) pastedQ.add(p.q);
  }
  let aiLike = 0;
  let manip = 0;
  for (const a of answers) {
    const t = typeOf.get(`${a.questionId}:${a.questionVersion}`);
    if (!["short_answer", "long_answer", "case_study", "take_home"].includes(t ?? "")) continue;
    const text = (a.answer as any)?.text;
    if (typeof text !== "string") continue;
    if (aiWrittenSignal(text, { pasted: pastedQ.has(a.questionId) }) >= 0.6) aiLike++;
    if (scanText(text, "assessment_answer").some((f) => f.severity !== "low")) manip++;
  }
  if (aiLike)
    flags.push({
      key: "ai_written_signal",
      severity: "info",
      label: "May read like generated text",
      detail: `${aiLike} answer(s). This is a rough signal from wording and pasting, not proof. Ask the candidate to explain their answer.`,
    });
  if (manip)
    flags.push({
      key: "manipulation_attempt",
      severity: "warn",
      label: "Answer contains instructions aimed at the grader",
      detail: `${manip} answer(s) had text like "ignore your instructions". It was ignored by the AI grader. A person should decide what it means.`,
    });
  return flags;
}

export const severityOf = (flags: IntegrityFlag[]): "none" | "info" | "warn" =>
  flags.some((f) => f.severity === "warn") ? "warn" : flags.length ? "info" : "none";

/** Queue job: delete webcam snapshots older than their expiry (30 days). Returns how many were removed. */
export async function purgeSnapshots(db: Db, now = new Date()) {
  const rows = await db
    .delete(integritySnapshots)
    .where(lt(integritySnapshots.expiresAt, now))
    .returning({ id: integritySnapshots.id });
  return { deleted: rows.length };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Helpers for campus tests: people, a college with a TPO, a job with a published test, a drive, and a student who takes the test. */
import type { TestDb } from "../helpers/setup-test-db";
import type { Actor } from "../../src/server/ats/ctx";
import { makeActors, openJob } from "../ats/_kit";
import { useCollectingQueue } from "../helpers/screening-kit";
import { createCollege, addContact } from "../../src/server/campus/colleges";
import { createCampusDrive, setCampusDriveStatus } from "../../src/server/campus/drive";
import { publishMicrosite } from "../../src/server/campus/microsite";
import { issueTpoLink, resolveTpo } from "../../src/server/campus/tpo";
import { mcq, publishedTest } from "../assessments/_kit";
import { startAttempt, saveAnswer, submitAttempt } from "../../src/server/assessments/attempt";
import { processGrading } from "../../src/server/assessments/grading";
import { hashToken } from "../../src/server/assessments/invites";
import { assessmentAttempts, assessmentInvites } from "../../src/server/db/schema";
import { eq } from "drizzle-orm";

export { makeActors, openJob, useCollectingQueue };

export const iso = (ms: number) => new Date(ms).toISOString();

export async function college(
  a: Actor,
  name: string,
  tpoEmail: string,
  extra: Record<string, unknown> = {},
) {
  const c: any = await createCollege(a, { name, city: "Pune", tier: "tier2", ...extra } as any);
  const k: any = await addContact(a, c.id, {
    name: `${name} Placement`,
    email: tpoEmail,
    role: "tpo",
  });
  const l: any = await issueTpoLink(a, k.id);
  const token: string = l.link.split("/tpo/")[1];
  return { college: c, contact: k, token };
}

/** A published job, a published one-question test for it and a drive for a college. */
export async function setupDrive(
  t: TestDb,
  admin: Actor,
  collegeId: string,
  over: Record<string, unknown> = {},
) {
  const job = await openJob(admin, {
    title: `Campus Role ${Math.random().toString(36).slice(2, 6)}`,
  });
  const q = await mcq(admin, `Q ${Math.random()}`);
  const test = await publishedTest(admin, job.id, [
    {
      id: "a",
      title: "Basics",
      time_limit_min: null,
      items: [{ kind: "fixed", question_id: q.id, points: 10 }],
    },
  ]);
  const now = Date.now();
  const d: any = await createCampusDrive(admin, {
    college_id: collegeId,
    job_id: job.id,
    name: "Campus Drive",
    mode: "on_campus",
    venue: "Main hall",
    starts_at: iso(now + 5 * 86_400_000),
    ends_at: iso(now + 5 * 86_400_000 + 8 * 3_600_000),
    registration_opens_at: iso(now - 86_400_000),
    registration_closes_at: iso(now + 86_400_000),
    assessment_id: test.id,
    ...over,
  } as any);
  await publishMicrosite(admin, d.id, true);
  await setCampusDriveStatus(admin, d.id, "registration_open");
  return { job, test, drive: d, question: q };
}

/** Takes the one-question test from an invite link: the right answer for "good", the wrong one otherwise; then grades it like the worker would. */
export async function takeTest(db: TestDb["db"], link: string, questionId: string, good: boolean) {
  const token = link.split("/t/")[1];
  await startAttempt(db, token, {}, null);
  await saveAnswer(db, token, questionId, { answer: { selected: [good ? "a" : "b"] } });
  await submitAttempt(db, token);
  const [inv] = await db
    .select()
    .from(assessmentInvites)
    .where(eq(assessmentInvites.tokenHash, hashToken(token)));
  const [at] = await db
    .select()
    .from(assessmentAttempts)
    .where(eq(assessmentAttempts.inviteId, inv.id));
  await processGrading(db, at.id);
}
export { resolveTpo };

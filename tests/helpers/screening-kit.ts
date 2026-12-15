/* eslint-disable @typescript-eslint/no-explicit-any */
/** Helpers for screening tests: a job with an approved rubric, applicants with resume text, a queue that collects scoring jobs, a drain. */
import { eq } from "drizzle-orm";
import type { Db } from "../../src/server/db/client";
import type { Actor } from "../../src/server/ats/ctx";
import * as A from "../../src/server/ats/applications";
import * as C from "../../src/server/ats/candidates";
import { scoreRuns } from "../../src/server/db/schema";
import { setJobQueue } from "../../src/server/queue/service";
import type { JobQueue } from "../../src/server/queue/types";
import { processAutoScore } from "../../src/server/screening/auto";
import { approveRubric } from "../../src/server/screening/approve";
import { processScoreItem } from "../../src/server/screening/runs";
import { saveRubric, type RubricInput } from "../../src/server/screening/rubric";

export const queue: { name: string; payload: any }[] = [];
class Collect implements JobQueue {
  async enqueue(name: string, payload?: unknown) {
    queue.push({ name, payload });
    return "job";
  }
  async schedule() {}
}
export function useCollectingQueue() {
  process.env.MAGNET_INTAKE_INLINE = "off";
  process.env.MAGNET_SCREENING_INLINE = "off";
  queue.length = 0;
  setJobQueue(new Collect());
}

/** Runs the queued screening jobs with `workers` in parallel, like the worker would. */
export async function drainScoring(db: Db, workers = 8): Promise<number> {
  let n = 0;
  const next = async () => {
    for (;;) {
      const j = queue.shift();
      if (!j) return;
      if (j.name === "screening.score_application")
        await processScoreItem(db, j.payload.runId, j.payload.applicationId);
      else if (j.name === "screening.score_new")
        await processAutoScore(db, j.payload.applicationId);
      n++;
    }
  };
  await Promise.all(Array.from({ length: workers }, next));
  return n;
}

export interface ApplicantSpec {
  name: string;
  text: string;
  city?: string;
  experienceMonths?: number;
  notice?: number;
  skills?: string[];
  education?: { institution: string; degree?: string }[];
  answers?: { question: string; answer: string }[];
}
let seq = 0;
export async function addApplicant(a: Actor, jobId: string, s: ApplicantSpec) {
  seq++;
  const r = await C.createCandidate(a, {
    fullName: s.name,
    email: `cand${seq}-${Date.now()}@example.test`,
    city: s.city,
    totalExperienceMonths: s.experienceMonths,
    noticePeriodDays: s.notice,
    skills: s.skills ?? [],
  });
  await C.addFile(a, r.candidate.id, { name: "resume.txt", parsedText: s.text });
  if (s.education)
    await C.addProfileVersion(a, r.candidate.id, { education: s.education }, "parser");
  const app = await A.addApplication(a, { candidateId: r.candidate.id, jobId, answers: s.answers });
  return { candidateId: r.candidate.id as string, applicationId: app.id as string };
}

export const RUBRIC: RubricInput = {
  criteria: [
    { label: "TypeScript and Node", weight: 8, keywords: ["typescript", "node"] },
    { label: "SQL databases", weight: 6, keywords: ["sql", "postgres", "postgresql"] },
    { label: "Led a team", weight: 4, keywords: ["led", "mentored", "managed team"] },
    { label: "Event management", weight: 2, tier: "nice", keywords: ["event"] },
  ],
  knockouts: [
    { type: "min_experience", label: "At least 2 years", params: { min_months: 24 } },
    { type: "notice_period", label: "Joins within 60 days", params: { max_days: 60 } },
  ],
  redFlags: [{ label: "Unexplained career gap" }],
  evidenceRules: "Count a skill only when work done with it is described.",
};
export async function approvedRubric(a: Actor, jobId: string, input: RubricInput = RUBRIC) {
  const saved = (await saveRubric(a, jobId, input)) as { version: number };
  await approveRubric(a, jobId, saved.version, { viaSession: true });
  return saved.version;
}

export const STRONG = [
  "Senior Backend Engineer",
  "Built and shipped a TypeScript and Node API serving 2 million users, owned the service end to end.",
  "Designed Postgres schemas and tuned SQL queries, reduced p95 latency by 40%.",
  "Led a team of 5 engineers and mentored three juniors.",
  "Skills: TypeScript, Node, SQL, Docker",
].join("\n");
export const WEAK = [
  "Operations Associate",
  "Handled vendor invoices and filing.",
  "Skills: Excel, Word",
].join("\n");

export async function runStatus(db: Db, runId: string) {
  return (await db.select().from(scoreRuns).where(eq(scoreRuns.id, runId)))[0];
}

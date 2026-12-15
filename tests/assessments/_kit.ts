/* eslint-disable @typescript-eslint/no-explicit-any */
/** Helpers for assessment tests: a bank with every graded kind of question, a published test, invited applicants and a candidate who answers. */
import type { Actor } from "../../src/server/ats/ctx";
import { createQuestion } from "../../src/server/assessments/questions";
import { createAssessment, setAssessmentStatus } from "../../src/server/assessments/builder";
import { createInvites } from "../../src/server/assessments/invites";
import { addApplicant, STRONG } from "../helpers/screening-kit";

export async function q(a: Actor, input: Parameters<typeof createQuestion>[1]) {
  return (await createQuestion(a, input)) as any;
}

export const mcq = (a: Actor, title = "Capital of France", tags = ["geo"], difficulty = "easy") =>
  q(a, {
    type: "mcq_single",
    title,
    tags,
    difficulty: difficulty as any,
    content: {
      prompt: "Which city is the capital of France?",
      options: [
        { id: "a", text: "Paris" },
        { id: "b", text: "Lyon" },
        { id: "c", text: "Nice" },
      ],
    },
    answer_key: { correct: ["a"] },
  });

export const multi = (a: Actor, title = "Prime numbers") =>
  q(a, {
    type: "mcq_multiple",
    title,
    tags: ["math"],
    content: {
      prompt: "Pick the primes.",
      options: [
        { id: "a", text: "2" },
        { id: "b", text: "3" },
        { id: "c", text: "4" },
        { id: "d", text: "9" },
      ],
    },
    answer_key: { correct: ["a", "b"] },
  });

export const situational = (a: Actor, title = "Late delivery") =>
  q(a, {
    type: "situational",
    title,
    tags: ["judgement"],
    content: {
      scenario:
        "A vendor tells you on the morning of the event that the stage will be two hours late.",
      prompt: "What would you do first?",
      options: [
        { id: "a", text: "Tell the client straight away and share a plan B" },
        { id: "b", text: "Wait and see if it arrives" },
        { id: "c", text: "Blame the vendor in the group chat" },
      ],
    },
    answer_key: { scores: { a: 100, b: 40, c: 0 } },
  });

export const shortAnswer = (a: Actor, title = "Capital of Italy") =>
  q(a, {
    type: "short_answer",
    title,
    tags: ["geo"],
    content: { prompt: "Capital of Italy?" },
    answer_key: { accepted: ["Rome", "Roma"] },
  });

export const longAnswer = (a: Actor, title = "Explain an index") =>
  q(a, {
    type: "long_answer",
    title,
    tags: ["sql"],
    difficulty: "hard",
    content: { prompt: "Explain what a database index is and one trade-off." },
    answer_key: {
      rubric: [
        { label: "Defines an index", points: 5, description: "speeds up lookups" },
        { label: "Names a trade-off", points: 5, description: "slower writes or more storage" },
      ],
    },
  });

export const typing = (a: Actor) =>
  q(a, {
    type: "typing",
    title: "Typing test",
    tags: ["typing"],
    content: {
      passage: "The quick brown fox jumps over the lazy dog near the river bank.",
      seconds: 60,
    },
    answer_key: { min_wpm: 20, min_accuracy: 80 },
  });

export const coding = (a: Actor, title = "Sum two numbers") =>
  q(a, {
    type: "coding",
    title,
    tags: ["code"],
    difficulty: "medium",
    content: {
      prompt: "Read two integers and print their sum.",
      languages: ["python", "javascript"],
      starter: { python: "a, b = map(int, input().split())\n" },
      samples: [{ input: "1 2", expected: "3" }],
    },
    answer_key: {
      tests: [
        { input: "10 20", expected: "30", hidden: true },
        { input: "-5 5", expected: "0", hidden: true },
      ],
      compare: "trim",
    },
  });

export const whiteboard = (a: Actor) =>
  q(a, {
    type: "whiteboard",
    title: "Draw the signup flow",
    content: { prompt: "Sketch a signup flow." },
    answer_key: { rubric: [{ label: "Clear steps", points: 10, description: "" }] },
  });

export async function publishedTest(
  a: Actor,
  jobId: string | null,
  sections: any[],
  over: Record<string, unknown> = {},
) {
  const t = (await createAssessment(a, {
    name: "Screening test",
    job_id: jobId,
    sections,
    ...over,
  } as any)) as any;
  await setAssessmentStatus(a, t.id, "published");
  return t;
}

export async function applicant(a: Actor, jobId: string, name: string) {
  return addApplicant(a, jobId, { name, text: STRONG, experienceMonths: 48, notice: 30 });
}

/** Invites one application by link and returns the token. */
export async function inviteToken(
  a: Actor,
  assessmentId: string,
  applicationId: string,
  over: Record<string, unknown> = {},
) {
  const r = (await createInvites(a, assessmentId, {
    application_ids: [applicationId],
    channel: "link",
    ...over,
  } as any)) as any;
  const link: string = r.invites[0].link;
  return { token: link.split("/t/")[1], invite: r.invites[0], result: r };
}

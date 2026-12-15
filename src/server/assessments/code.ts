/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Running candidate code (plan 7.15). Everything goes to the Judge0 sandbox (judge0.ts); nothing runs in this process.
 *   sample run: only the sample cases; the candidate sees input, expected and their own output.
 *   full run  : samples plus the HIDDEN cases; the candidate sees how many hidden cases passed, never their input, expected output or errors.
 * Limits: output length per case, CPU seconds, memory, source size, runs per question per minute and per attempt, one run at a time.
 */
import { and, eq, gte, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { codeRuns } from "../db/schema";
import { TestError, openForWrite } from "./attempt";
import { languageByKey, MAX_SOURCE_CHARS, sourceHash } from "./judge0";
import { executeTests, testSet } from "./code-exec";
import { runnerForWorkspace } from "./runner";

const busy = new Set<string>();
const MAX_RUNS_PER_ATTEMPT = 80;
const MAX_RUNS_PER_MINUTE = 8;

export async function runCode(
  db: Db,
  token: string,
  questionId: string,
  input: { language: string; source: string; full?: boolean },
  now = new Date(),
) {
  const { o, at, v } = await openForWrite(db, token, questionId, now);
  if (v.type !== "coding") throw new TestError(400, "not_code", "This is not a coding question");
  const content = v.content as any;
  if (!languageByKey(input.language) || !content.languages.includes(input.language))
    throw new TestError(400, "bad_language", "That language is not allowed for this question");
  if (typeof input.source !== "string" || !input.source.trim())
    throw new TestError(400, "empty", "Write some code first");
  if (input.source.length > MAX_SOURCE_CHARS)
    throw new TestError(413, "too_large", "The code is too long");
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(codeRuns)
    .where(eq(codeRuns.attemptId, at.id));
  if (n >= MAX_RUNS_PER_ATTEMPT)
    throw new TestError(429, "run_limit", "You have used all your test runs for this assessment");
  const [{ m }] = await db
    .select({ m: sql<number>`count(*)::int` })
    .from(codeRuns)
    .where(
      and(
        eq(codeRuns.attemptId, at.id),
        eq(codeRuns.questionId, questionId),
        gte(codeRuns.createdAt, new Date(now.getTime() - 60_000)),
      ),
    );
  if (m >= MAX_RUNS_PER_MINUTE)
    throw new TestError(429, "slow_down", "Please wait a moment before running again");
  if (busy.has(at.id)) throw new TestError(429, "busy", "Your last run is still going");
  busy.add(at.id);
  try {
    const set = testSet(content, v.answerKey);
    const out = await executeTests(
      input.language,
      input.source,
      set,
      !!input.full,
      await runnerForWorkspace(db, o.assessment.workspaceId),
    );
    await db.insert(codeRuns).values({
      attemptId: at.id,
      questionId,
      language: input.language,
      sourceHash: sourceHash(input.language, input.source),
      mode: input.full ? "full" : "sample",
      passed: out.passed,
      total: out.total,
      visible: out.visible as any,
      status: out.status,
      durationMs: out.duration_ms,
    });
    // what the candidate may see: hidden cases only as counts
    return {
      status: out.status,
      passed: out.passed,
      total: out.total,
      hidden: out.hidden_total ? { passed: out.hidden_passed, total: out.hidden_total } : null,
      visible: out.visible,
      duration_ms: out.duration_ms,
      message:
        out.status === "runner_down"
          ? "The code runner is not available right now. Your code is saved and a person will read it."
          : out.status === "compile_error"
            ? "Your code did not compile."
            : out.status === "timeout"
              ? "A test took too long to run."
              : null,
    };
  } finally {
    busy.delete(at.id);
  }
}

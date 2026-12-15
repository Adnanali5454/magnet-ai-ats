/* eslint-disable @typescript-eslint/no-explicit-any */
/** Running a set of test cases on the sandbox and summarising the outcome. Shared by the candidate "Run" button and by grading. */
import { getCodeRunner, type CaseResult, type CodeRunner, type RunCase } from "./judge0";

export interface CodeTestSet {
  samples: RunCase[];
  hidden: RunCase[];
  compare: "trim" | "exact" | "tokens";
  cpuSeconds: number;
  memoryKb: number;
}
export function testSet(content: any, key: any): CodeTestSet {
  const samples: RunCase[] = (content.samples ?? []).map((c: any, i: number) => ({
    id: `s${i + 1}`,
    stdin: c.input ?? "",
    expected: c.expected ?? "",
  }));
  const hidden: RunCase[] = (key.tests ?? []).map((c: any, i: number) => ({
    id: `h${i + 1}`,
    stdin: c.input ?? "",
    expected: c.expected ?? "",
    hiddenFlag: c.hidden !== false,
  })) as any;
  return {
    samples,
    hidden,
    compare: key.compare ?? "trim",
    cpuSeconds: content.cpu_seconds ?? 2,
    memoryKb: (content.memory_mb ?? 128) * 1024,
  };
}

export interface CodeOutcome {
  status: "ok" | "compile_error" | "timeout" | "runtime_error" | "runner_down";
  passed: number;
  total: number;
  hidden_passed: number;
  hidden_total: number;
  visible: {
    id: string;
    status: string;
    input: string;
    expected: string;
    output: string;
    error: string;
    time_ms: number | null;
  }[];
  duration_ms: number;
}

function summarise(
  set: CodeTestSet,
  results: CaseResult[],
  full: boolean,
  ms: number,
): CodeOutcome {
  const by = new Map(results.map((r) => [r.id, r]));
  const visible = set.samples.map((c) => {
    const r = by.get(c.id)!;
    return {
      id: c.id,
      status: r.status,
      input: c.stdin,
      expected: c.expected,
      output: r.stdout,
      error: r.stderr,
      time_ms: r.timeMs,
    };
  });
  const sampleOk = set.samples.filter((c) => by.get(c.id)?.ok).length;
  const hid = full ? set.hidden : [];
  const hiddenOk = hid.filter((c) => by.get(c.id)?.ok).length;
  const all = results;
  let status: CodeOutcome["status"] = "ok";
  if (all.some((r) => r.status === "not_run")) status = "runner_down";
  else if (all.length && all.every((r) => r.status === "internal_error")) status = "runner_down";
  else if (all.some((r) => r.status === "compile_error")) status = "compile_error";
  else if (all.some((r) => r.status === "time_limit")) status = "timeout";
  else if (all.some((r) => r.status === "runtime_error" || r.status === "memory_limit"))
    status = "runtime_error";
  return {
    status,
    passed: sampleOk + hiddenOk,
    total: set.samples.length + hid.length,
    hidden_passed: hiddenOk,
    hidden_total: hid.length,
    visible,
    duration_ms: ms,
  };
}

/** Runs the sets on the sandbox and returns the outcome. Never throws for a sandbox problem (status runner_down). */
export async function executeTests(
  language: string,
  source: string,
  set: CodeTestSet,
  full: boolean,
  runner: CodeRunner = getCodeRunner(),
): Promise<CodeOutcome> {
  const started = Date.now();
  const cases = full ? [...set.samples, ...set.hidden] : set.samples;
  if (!cases.length)
    return {
      status: "ok",
      passed: 0,
      total: 0,
      hidden_passed: 0,
      hidden_total: 0,
      visible: [],
      duration_ms: 0,
    };
  const results = await runner.run({
    language,
    source,
    cases,
    compare: set.compare,
    limits: { cpuSeconds: set.cpuSeconds, memoryKb: set.memoryKb },
  });
  return summarise(set, results, full, Date.now() - started);
}

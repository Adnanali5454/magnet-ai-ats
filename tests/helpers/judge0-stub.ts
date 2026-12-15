/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * A fake Judge0 for tests, driven by tests/fixtures/judge0/runs.json (responses in the Judge0 CE batch API shape).
 * Looks the run up by language, source and stdin, so a test controls the outcome by the code it submits. Records every request so
 * tests can check what was sent (auth header, limits, that stdin was base64 encoded).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

interface Case {
  stdin: string;
  status_id: number;
  stdout?: string;
  stderr?: string;
  compile_output?: string;
  message?: string;
  time?: string;
  memory?: number;
}
interface Run {
  name: string;
  language_id: number;
  source: string;
  cases: Case[];
}
const fixtures: { runs: Run[] } = JSON.parse(
  readFileSync(join(__dirname, "../fixtures/judge0/runs.json"), "utf8"),
);

const b64 = (s: string | undefined) =>
  s == null ? null : Buffer.from(s, "utf8").toString("base64");
const unb64 = (s: string) => Buffer.from(s, "base64").toString("utf8");
const STATUS: Record<number, string> = {
  1: "In Queue",
  2: "Processing",
  3: "Accepted",
  4: "Wrong Answer",
  5: "Time Limit Exceeded",
  6: "Compilation Error",
  11: "Runtime Error (NZEC)",
  12: "Runtime Error (Other)",
  13: "Internal Error",
};

export interface Recorded {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: any;
}

export function judge0Stub(
  opts: {
    down?: boolean;
    pollsBeforeDone?: number;
    about?: { status: number; body: unknown };
  } = {},
) {
  const calls: Recorded[] = [];
  const store = new Map<string, any>();
  const polls = new Map<string, number>();
  let n = 0;
  const fetchFn = (async (input: any, init: any = {}) => {
    const url = String(input);
    const headers = Object.fromEntries(
      Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]),
    );
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method: init.method ?? "GET", url, headers, body });
    if (opts.down) throw new TypeError("fetch failed");
    const J = (status: number, data: unknown) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { "content-type": "application/json" },
      });
    if (/\/about$/.test(url))
      return J(
        opts.about?.status ?? 200,
        opts.about?.body ?? { version: "1.13.1", homepage: "https://judge0.com" },
      );
    if (/\/languages$/.test(url)) return J(200, [{ id: 71, name: "Python (3.8.1)" }]);
    if (init.method === "POST" && /\/submissions\/batch/.test(url)) {
      const out = (body.submissions as any[]).map((s) => {
        const source = unb64(s.source_code);
        const stdin = unb64(s.stdin ?? "");
        const run = fixtures.runs.find(
          (r) => r.language_id === s.language_id && r.source === source,
        );
        const c = run?.cases.find((x) => x.stdin === stdin);
        const token = `tok-${++n}`;
        store.set(token, c ?? { stdin, status_id: 13, message: "no fixture for this run" });
        return { token };
      });
      return J(201, out);
    }
    if (/\/submissions\/batch/.test(url)) {
      const tokens = new URL(url).searchParams.get("tokens")!.split(",");
      const subs = tokens.map((token) => {
        const seen = (polls.get(token) ?? 0) + 1;
        polls.set(token, seen);
        const c = store.get(token);
        if (seen <= (opts.pollsBeforeDone ?? 0))
          return { token, status: { id: 2, description: STATUS[2] } };
        return {
          token,
          status: { id: c.status_id, description: STATUS[c.status_id] ?? "Other" },
          stdout: b64(c.stdout),
          stderr: b64(c.stderr),
          compile_output: b64(c.compile_output),
          message: c.message ? b64(c.message) : null,
          time: c.time ?? null,
          memory: c.memory ?? null,
        };
      });
      return J(200, { submissions: subs });
    }
    return J(404, { error: "not found" });
  }) as unknown as typeof fetch;
  return { fetch: fetchFn, calls };
}

export const SRC = {
  ok: "a, b = map(int, input().split())\nprint(a + b)\n",
  wrong: "a, b = map(int, input().split())\nprint(a - b)\n",
  syntax: "print(1 +\n",
  runtime: "raise SystemExit(3)\n",
  loop: "while True:\n    pass\n",
  examplesOnly: "print(3)\n",
};

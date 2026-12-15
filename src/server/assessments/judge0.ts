/**
 * Judge0 client (plan 5.4). Judge0 is AGPL-3.0, so it only ever runs as its own container (docker-compose.prod.yml, dev profile `judge0`);
 * Magnet talks to it over HTTP and never contains its code. Candidate code is NEVER run inside the Magnet process: every run goes to the
 * sandbox. Tests use a stubbed `fetch` (tests/helpers/fake-judge0.ts speaks the same HTTP protocol).
 *
 * Endpoints used (Judge0 CE 1.13): POST /submissions/batch?base64_encoded=true, GET /submissions/batch?tokens=..., GET /languages.
 * Auth: optional header X-Auth-Token (Judge0 default AUTHN_HEADER). Status ids: 3 accepted, 4 wrong answer, 5 time limit, 6 compile error,
 * 7 to 12 runtime errors, 13 internal error, 14 exec format error. Language ids below are the Judge0 CE 1.13.1 defaults; check /languages on yours.
 */
import { createHash } from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import { assertSafeUrl, blockedReason } from "../webhooks/ssrf";

export interface LanguageDef {
  key: string;
  label: string;
  judge0Id: number;
}
export const LANGUAGES: readonly LanguageDef[] = [
  { key: "python", label: "Python 3", judge0Id: 71 },
  { key: "javascript", label: "JavaScript (Node.js)", judge0Id: 63 },
  { key: "typescript", label: "TypeScript", judge0Id: 74 },
  { key: "java", label: "Java", judge0Id: 62 },
  { key: "cpp", label: "C++ (GCC)", judge0Id: 54 },
  { key: "c", label: "C (GCC)", judge0Id: 50 },
  { key: "csharp", label: "C# (Mono)", judge0Id: 51 },
  { key: "go", label: "Go", judge0Id: 60 },
  { key: "ruby", label: "Ruby", judge0Id: 72 },
  { key: "rust", label: "Rust", judge0Id: 73 },
  { key: "php", label: "PHP", judge0Id: 68 },
  { key: "kotlin", label: "Kotlin", judge0Id: 78 },
  { key: "swift", label: "Swift", judge0Id: 83 },
  { key: "sql", label: "SQL (SQLite)", judge0Id: 82 },
  { key: "bash", label: "Bash", judge0Id: 46 },
];
export const languageByKey = (k: string) => LANGUAGES.find((l) => l.key === k);

export type CaseStatus =
  | "accepted"
  | "wrong_answer"
  | "time_limit"
  | "compile_error"
  | "runtime_error"
  | "memory_limit"
  | "internal_error"
  | "not_run";

export interface RunCase {
  id: string;
  stdin: string;
  expected: string;
}
export interface CaseResult {
  id: string;
  status: CaseStatus;
  /** the case's output matched `expected` (only meaningful when status is accepted or wrong_answer) */
  ok: boolean;
  stdout: string;
  stderr: string;
  timeMs: number | null;
  memoryKb: number | null;
}
export interface RunLimits {
  cpuSeconds: number;
  memoryKb: number;
  /** characters of stdout and stderr kept per case */
  outputChars: number;
  /** wall clock for the whole batch, including queueing in the sandbox */
  totalMs: number;
}
export const DEFAULT_LIMITS: RunLimits = {
  cpuSeconds: 2,
  memoryKb: 128_000,
  outputChars: 4000,
  totalMs: 8000,
};
export const MAX_SOURCE_CHARS = 64_000;
export const MAX_CASES = 40;

export interface CodeRunner {
  readonly available: boolean;
  run(args: {
    language: string;
    source: string;
    cases: RunCase[];
    compare?: "trim" | "exact" | "tokens";
    limits?: Partial<RunLimits>;
  }): Promise<CaseResult[]>;
}

export function sameOutput(actual: string, expected: string, mode: "trim" | "exact" | "tokens") {
  if (mode === "exact") return actual === expected;
  if (mode === "tokens") {
    const a = actual.split(/\s+/).filter(Boolean);
    const b = expected.split(/\s+/).filter(Boolean);
    return a.length === b.length && a.every((x, i) => x === b[i]);
  }
  const norm = (s: string) =>
    s
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((l) => l.replace(/\s+$/, ""))
      .join("\n")
      .replace(/\n+$/, "");
  return norm(actual) === norm(expected);
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const unb64 = (s: string | null | undefined) =>
  s ? Buffer.from(s, "base64").toString("utf8") : "";
const clip = (s: string, n: number) =>
  s.length > n ? `${s.slice(0, n)}\n[output cut at ${n} characters]` : s;

function mapStatus(id: number): CaseStatus {
  if (id === 3) return "accepted";
  if (id === 4) return "wrong_answer";
  if (id === 5) return "time_limit";
  if (id === 6) return "compile_error";
  if (id >= 7 && id <= 12) return "runtime_error";
  if (id === 13 || id === 14) return "internal_error";
  return "internal_error";
}

export interface Judge0Options {
  baseUrl: string;
  authToken?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export class Judge0Runner implements CodeRunner {
  readonly available = true;
  private f: typeof fetch;
  private sleep: (ms: number) => Promise<void>;
  private now: () => number;
  constructor(private o: Judge0Options) {
    this.f = o.fetch ?? fetch;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = o.now ?? Date.now;
  }
  private headers() {
    return {
      "content-type": "application/json",
      ...(this.o.authToken ? { "x-auth-token": this.o.authToken } : {}),
    };
  }
  /**
   * The runner address is operator or admin supplied, so it gets the same SSRF guard as webhooks: https in production, no credentials in the URL,
   * no metadata, loopback (production) or private addresses. A private host works only when listed in WEBHOOK_ALLOW_PRIVATE_HOSTS (local dev).
   * Host names are resolved and every address checked (skipped when a test supplies its own fetch).
   */
  private async guard() {
    const u = assertSafeUrl(this.o.baseUrl);
    if (this.o.fetch) return;
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(host)) return;
    for (const a of await dns.lookup(host, { all: true })) {
      const why = blockedReason(a.address, host);
      if (why) throw new Error(`Refusing ${host}: ${why}`);
    }
  }
  private async call(path: string, init: RequestInit) {
    await this.guard();
    return this.f(this.url(path), { ...init, redirect: "error" });
  }
  private url(path: string) {
    return `${this.o.baseUrl.replace(/\/+$/, "")}${path}`;
  }

  async run(args: Parameters<CodeRunner["run"]>[0]): Promise<CaseResult[]> {
    const lang = languageByKey(args.language);
    if (!lang) throw new Error("That language is not available");
    if (args.source.length > MAX_SOURCE_CHARS) throw new Error("The code is too long");
    if (args.cases.length > MAX_CASES) throw new Error("Too many test cases");
    const L = { ...DEFAULT_LIMITS, ...args.limits };
    const mode = args.compare ?? "trim";
    const started = this.now();
    const submissions = args.cases.map((c) => ({
      source_code: b64(args.source),
      language_id: lang.judge0Id,
      stdin: b64(c.stdin),
      cpu_time_limit: L.cpuSeconds,
      wall_time_limit: Math.max(L.cpuSeconds * 2, 4),
      memory_limit: L.memoryKb,
      max_file_size: 1024,
      stack_limit: 64_000,
      max_processes_and_or_threads: 30,
      redirect_stderr_to_stdout: false,
    }));
    const empty = (status: CaseStatus): CaseResult[] =>
      args.cases.map((c) => ({
        id: c.id,
        status,
        ok: false,
        stdout: "",
        stderr: "",
        timeMs: null,
        memoryKb: null,
      }));
    let tokens: string[];
    try {
      const res = await this.call("/submissions/batch?base64_encoded=true", {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ submissions }),
        signal: AbortSignal.timeout(Math.max(1000, L.totalMs)),
      });
      if (!res.ok) return empty("internal_error");
      const created = (await res.json()) as { token?: string }[];
      tokens = created.map((x) => x.token ?? "");
      if (tokens.length !== args.cases.length || tokens.some((t) => !t))
        return empty("internal_error");
    } catch {
      return empty("internal_error");
    }

    const done = new Map<string, Record<string, unknown>>();
    let wait = 150;
    while (done.size < tokens.length && this.now() - started < L.totalMs) {
      await this.sleep(wait);
      wait = Math.min(600, wait * 1.5);
      const pending = tokens.filter((t) => !done.has(t));
      try {
        const res = await this.call(
          `/submissions/batch?base64_encoded=true&fields=token,status,stdout,stderr,compile_output,message,time,memory&tokens=${pending.join(",")}`,
          { headers: this.headers(), signal: AbortSignal.timeout(3000) },
        );
        if (!res.ok) continue;
        const body = (await res.json()) as { submissions?: Record<string, unknown>[] };
        for (const s of body.submissions ?? []) {
          const st = (s.status as { id?: number } | undefined)?.id ?? 0;
          if (st > 2) done.set(String(s.token), s);
        }
      } catch {
        /* try again until the wall clock runs out */
      }
    }
    return args.cases.map((c, i) => {
      const s = done.get(tokens[i]);
      if (!s)
        return {
          id: c.id,
          status: "time_limit" as const,
          ok: false,
          stdout: "",
          stderr: "",
          timeMs: null,
          memoryKb: null,
        };
      const id = (s.status as { id: number }).id;
      let status = mapStatus(id);
      if (id === 5 || (id === 11 && /memory/i.test(String(s.message ?? ""))))
        status = id === 5 ? "time_limit" : "memory_limit";
      const stdout = clip(unb64(s.stdout as string), L.outputChars);
      const stderr = clip(
        unb64((s.stderr as string) || (s.compile_output as string)),
        L.outputChars,
      );
      // Judge0 was given no expected output, so a finished run is accepted (id 3) and we compare here
      const finished = status === "accepted" || status === "wrong_answer";
      const ok = finished && sameOutput(unb64(s.stdout as string), c.expected, mode);
      return {
        id: c.id,
        status: finished ? (ok ? "accepted" : "wrong_answer") : status,
        ok,
        stdout,
        stderr,
        timeMs: s.time == null ? null : Math.round(Number(s.time) * 1000),
        memoryKb: s.memory == null ? null : Number(s.memory),
      };
    });
  }

  async languages(): Promise<{ id: number; name: string }[]> {
    const res = await this.call("/languages", { headers: this.headers() });
    return res.ok ? ((await res.json()) as { id: number; name: string }[]) : [];
  }
}

/** Used when no sandbox is configured: every run says so plainly and the answer is left for a person to read. */
export class OfflineRunner implements CodeRunner {
  readonly available = false;
  async run(args: Parameters<CodeRunner["run"]>[0]): Promise<CaseResult[]> {
    return args.cases.map((c) => ({
      id: c.id,
      status: "not_run" as const,
      ok: false,
      stdout: "",
      stderr: "",
      timeMs: null,
      memoryKb: null,
    }));
  }
}

let override: CodeRunner | undefined;
/** Tests install a runner built on a stubbed fetch. */
export function setCodeRunner(r: CodeRunner | undefined) {
  override = r;
}
export const hasRunnerOverride = () => !!override;
export function getCodeRunner(): CodeRunner {
  if (override) return override;
  const url = process.env.JUDGE0_URL;
  if (!url) return new OfflineRunner();
  return new Judge0Runner({ baseUrl: url, authToken: process.env.JUDGE0_AUTH_TOKEN || undefined });
}
export const sourceHash = (language: string, source: string) =>
  createHash("sha256").update(`${language}\n${source}`).digest("hex");

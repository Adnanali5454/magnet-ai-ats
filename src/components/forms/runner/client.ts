/** How the form page talks to the server. The builder preview swaps this for a local stand-in so nothing is saved. */
import type { Answers, FileRef } from "@/lib/forms/types";

export class RunnerError extends Error {
  constructor(
    message: string,
    public status: number,
    public problems?: { id: string; error: string }[],
    public field?: string,
  ) {
    super(message);
  }
}
export interface SaveBody {
  token?: string;
  variant?: "A" | "B";
  answers: Answers;
  hidden: Record<string, string>;
  current?: string;
  visited: string[];
  locale?: string;
  website?: string;
}
export interface RunnerClient {
  save(body: SaveBody): Promise<{ token: string; done?: boolean }>;
  submit(
    body: SaveBody & { captchaToken?: string },
  ): Promise<{ ending: string; score?: number; maxScore?: number }>;
  upload(token: string, questionId: string, blob: Blob, name: string): Promise<FileRef>;
  slots(questionId: string): Promise<{ starts_at: string; ends_at: string }[]>;
  /** fire and forget on page hide */
  beacon?(body: SaveBody): void;
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: "same-origin", ...init });
  } catch {
    throw new RunnerError("No connection. Check your internet and try again.", 0);
  }
  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    problems?: { id: string; error: string }[];
    field?: string;
  };
  if (!res.ok)
    throw new RunnerError(
      body.error ?? "Something went wrong. Please try again.",
      res.status,
      body.problems,
      body.field,
    );
  return body as T;
}

export function liveClient(slug: string): RunnerClient {
  const base = `/api/forms/public/${slug}`;
  const post = (path: string, body: unknown) =>
    call<never>(`${base}/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return {
    save: (b) => post("save", b),
    submit: (b) => post("submit", b),
    async upload(token, questionId, blob, name) {
      const f = new FormData();
      f.set("token", token);
      f.set("question", questionId);
      f.set("file", blob, name);
      return call<FileRef>(`${base}/upload`, { method: "POST", body: f });
    },
    async slots(questionId) {
      const r = await call<{ slots: { starts_at: string; ends_at: string }[] }>(
        `${base}/slots?q=${encodeURIComponent(questionId)}`,
      );
      return r.slots;
    },
    beacon(body) {
      try {
        navigator.sendBeacon?.(
          `${base}/save`,
          new Blob([JSON.stringify(body)], { type: "application/json" }),
        );
      } catch {
        /* best effort */
      }
    },
  };
}

/** Candidate test page: calls to /api/t/:token (public, token scoped). Plain fetch, no cookies. */
export class TestApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: string,
  ) {
    super(message);
  }
}

export async function tapi<T>(
  token: string,
  path: string,
  init?: { method?: string; body?: unknown; keepalive?: boolean; form?: FormData },
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/t/${encodeURIComponent(token)}${path}`, {
      method: init?.method ?? (init?.body !== undefined || init?.form ? "POST" : "GET"),
      credentials: "omit",
      keepalive: init?.keepalive,
      headers: init?.body !== undefined ? { "content-type": "application/json" } : undefined,
      body: init?.form ?? (init?.body !== undefined ? JSON.stringify(init.body) : undefined),
    });
  } catch {
    throw new TestApiError("No connection", 0, "offline");
  }
  const json = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
  if (!res.ok)
    throw new TestApiError(
      json.error ?? `Request failed (${res.status})`,
      res.status,
      json.code ?? "error",
    );
  return json as T;
}

export interface TestInfo {
  assessment: {
    name: string;
    description: string | null;
    mode: "timed" | "take_home";
    time_limit_min: number | null;
    sections: { title: string; time_limit_min: number | null }[];
    integrity_enabled: boolean;
    webcam_enabled: boolean;
  };
  candidate_first_name: string | null;
  extra_time_pct: number;
  expires_at: string;
  status: string;
  server_now: string;
}

export interface TestQuestion {
  id: string;
  type: string;
  title: string;
  points: number;
  content: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  answer: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  seq: number;
  typing_started_at: string | null;
  last_run: { passed: number; total: number; status: string; visible: any[] } | null; // eslint-disable-line @typescript-eslint/no-explicit-any
}
export interface TestSection {
  section_id: string;
  title: string;
  time_limit_min: number | null;
  locked: boolean;
  questions: TestQuestion[];
}
export interface TestState {
  server_now: string;
  status: string;
  mode: "timed" | "take_home";
  deadline_at: string;
  section_deadline_at: string | null;
  current_section: number;
  sequential: boolean;
  integrity: { enabled: boolean; webcam: boolean };
  assessment: { name: string };
  sections: TestSection[];
}

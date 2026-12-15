import { ApiError } from "./api";

/** Calls the same resources as /api/v1 but with the sign-in cookie (/api/app). Returns `data`; throws ApiError with the server's plain message. */
export async function app<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`/api/app${path}`, {
    method: init?.method ?? "GET",
    credentials: "same-origin",
    headers: init?.body === undefined ? undefined : { "content-type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const json = (await res.json().catch(() => ({}))) as {
    data?: T;
    error?: { message?: string; details?: unknown };
  };
  if (!res.ok) {
    const e = new ApiError(json.error?.message ?? `Request failed (${res.status})`, res.status);
    (e as ApiError & { details?: unknown }).details = json.error?.details;
    throw e;
  }
  return json.data as T;
}
export const appPage = async <T>(path: string) => {
  const res = await fetch(`/api/app${path}`, { credentials: "same-origin" });
  const json = (await res.json().catch(() => ({}))) as {
    data?: T[];
    next_cursor?: string | null;
    error?: { message?: string };
  };
  if (!res.ok)
    throw new ApiError(json.error?.message ?? `Request failed (${res.status})`, res.status);
  return { data: json.data ?? [], next_cursor: json.next_cursor ?? null };
};
export const qs = (o: Record<string, string | number | boolean | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o))
    if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

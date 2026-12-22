import { AiError, httpError } from "../errors";

export const PROVIDER_TIMEOUT_MS = 60_000;

/** POST/GET with a timeout. Network errors and timeouts become typed AiErrors; HTTP errors are mapped by status. Never logs bodies or keys. */
export async function providerFetch(
  fetchFn: typeof fetch | undefined,
  url: string,
  init: RequestInit,
  what: string,
  signal?: AbortSignal,
  timeoutMs = PROVIDER_TIMEOUT_MS,
): Promise<unknown> {
  const f = fetchFn ?? globalThis.fetch;
  const timeout = AbortSignal.timeout(timeoutMs);
  let res: Response;
  try {
    res = await f(url, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch (e) {
    const name = e instanceof Error ? e.name : "";
    if (name === "TimeoutError" || name === "AbortError")
      throw new AiError("timeout", `${what}: timed out`);
    throw new AiError("unavailable", `${what}: network error`);
  }
  if (!res.ok) throw httpError(res.status, res.headers.get("retry-after"), what);
  try {
    return await res.json();
  } catch {
    throw new AiError("unavailable", `${what}: unreadable response`);
  }
}

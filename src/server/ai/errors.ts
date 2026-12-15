export type AiErrorCode =
  | "budget_exceeded"
  | "not_configured"
  | "auth"
  | "rate_limited"
  | "unavailable"
  | "timeout"
  | "invalid_output"
  | "unsupported"
  | "bad_request";

/** Typed error from the AI gateway. `retryable` errors are retried with backoff inside the gateway. */
export class AiError extends Error {
  constructor(
    readonly code: AiErrorCode,
    message: string,
    readonly opts: { status?: number; retryAfterMs?: number } = {},
  ) {
    super(message);
    this.name = "AiError";
  }
  get retryable() {
    return this.code === "rate_limited" || this.code === "unavailable" || this.code === "timeout";
  }
}

/** The monthly budget is used up; the call was not made. */
export class BudgetExceeded extends AiError {
  constructor(
    readonly spentUsd: number,
    readonly capUsd: number,
  ) {
    super(
      "budget_exceeded",
      `The monthly AI budget of $${capUsd.toFixed(2)} is used up ($${spentUsd.toFixed(2)} spent). Raise it in Settings > AI to continue.`,
    );
    this.name = "BudgetExceeded";
  }
}

export function httpError(status: number, retryAfter: string | null, what: string): AiError {
  const ra = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : undefined;
  if (status === 401 || status === 403)
    return new AiError("auth", `${what}: the key was refused`, { status });
  if (status === 429)
    return new AiError("rate_limited", `${what}: rate limited`, { status, retryAfterMs: ra });
  if (status >= 500)
    return new AiError("unavailable", `${what}: service error ${status}`, {
      status,
      retryAfterMs: ra,
    });
  return new AiError("bad_request", `${what}: request rejected (${status})`, { status });
}

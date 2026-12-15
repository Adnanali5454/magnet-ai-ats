/** One error shape for the whole public API: { error: { code, message, details? }, request_id } */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}
export const errors = {
  unauthorized: (m = "Missing or invalid API key") => new ApiError(401, "unauthorized", m),
  forbidden: (m = "This key cannot do that") => new ApiError(403, "forbidden", m),
  notFound: (m = "Not found") => new ApiError(404, "not_found", m),
  invalid: (m: string, details?: unknown) => new ApiError(400, "invalid_request", m, details),
  conflict: (m: string) => new ApiError(409, "conflict", m),
  tooMany: (resetSec: number) =>
    new ApiError(429, "rate_limited", `Too many requests. Try again in ${resetSec} seconds.`),
};

export function errorBody(e: ApiError, requestId: string) {
  return {
    error: {
      code: e.code,
      message: e.message,
      ...(e.details === undefined ? {} : { details: e.details }),
    },
    request_id: requestId,
  };
}

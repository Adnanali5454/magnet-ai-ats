/** A short, safe view of a job payload for run history and the Jobs page: secret looking keys are hidden, long text is cut. */

const SECRET_KEY =
  /secret|token|password|passwd|authorization|api[-_]?key|credential|otp|cookie|signature|private/i;
const MAX_STRING = 60;
const MAX_KEYS = 12;
const MAX_DEPTH = 3;

export function summarisePayload(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    return value.length > MAX_STRING
      ? `${value.slice(0, MAX_STRING)}... (${value.length} chars)`
      : value;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (depth >= MAX_DEPTH) return "...";
  if (Array.isArray(value)) {
    const head = value.slice(0, 5).map((v) => summarisePayload(v, depth + 1));
    return value.length > 5 ? [...head, `... ${value.length - 5} more`] : head;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>);
    for (const [k, v] of entries.slice(0, MAX_KEYS)) {
      out[k] = SECRET_KEY.test(k) ? "[hidden]" : summarisePayload(v, depth + 1);
    }
    if (entries.length > MAX_KEYS) out["..."] = `${entries.length - MAX_KEYS} more keys`;
    return out;
  }
  return String(value);
}

/**
 * Masking of secrets before anything is stored or logged (connector logs, structured logs, webhook logs).
 * Three layers: by key name, by well known token shapes inside free text, and by exact secret values the caller knows about.
 */
export const MASK = "[masked]";

const SECRET_KEY =
  /(secret|password|passwd|token|api[_-]?key|apikey|authorization|auth[_-]?key|credential|cookie|signature|private[_-]?key|client[_-]?secret|bearer)/i;

/** Query parameters that carry secrets in URLs. */
const SECRET_QUERY =
  /^(access_token|refresh_token|id_token|token|api_key|apikey|key|secret|client_secret|code|signature|sig|authkey|auth_key)$/i;

const TOKEN_SHAPES: RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bBasic\s+[A-Za-z0-9+/=]{8,}/gi,
  /\bmgk_[A-Za-z0-9_-]{10,}/g, // Magnet API keys
  /\bwhsec_[A-Za-z0-9+/=_-]{8,}/g, // Standard Webhooks secrets
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, // JWTs
  /\bxox[abprs]-[A-Za-z0-9-]{8,}/g, // Slack tokens
  /\bEAA[A-Za-z0-9]{20,}/g, // Meta access tokens
  /\b\d{6,}:[A-Za-z0-9_-]{30,}/g, // Telegram bot tokens
];

export function maskText(text: string, known: readonly string[] = []): string {
  let out = text;
  for (const s of known) if (s && s.length >= 4) out = out.split(s).join(MASK);
  for (const re of TOKEN_SHAPES) out = out.replace(re, MASK);
  // "key": "value" and key=value pairs with secret looking keys
  out = out.replace(
    /("?(?:[A-Za-z0-9_-]*(?:secret|password|token|api[_-]?key|authorization|credential|signature)[A-Za-z0-9_-]*)"?\s*[:=]\s*)("[^"]*"|[^\s,&}]+)/gi,
    (_m, k: string, v: string) => `${k}${v.startsWith('"') ? `"${MASK}"` : MASK}`,
  );
  return out;
}

export function maskUrl(raw: string, known: readonly string[] = []): string {
  try {
    const u = new URL(raw);
    if (u.username || u.password) {
      u.username = "";
      u.password = "";
    }
    for (const k of [...u.searchParams.keys()])
      if (SECRET_QUERY.test(k)) u.searchParams.set(k, MASK);
    // Telegram style: /bot<token>/method
    u.pathname = u.pathname.replace(/\/bot\d{6,}:[A-Za-z0-9_-]+/g, `/bot${MASK}`);
    return maskText(decodeURIComponent(u.toString()).replace(/%5Bmasked%5D/gi, MASK), known);
  } catch {
    return maskText(raw, known);
  }
}

export function maskValue(value: unknown, known: readonly string[] = [], depth = 0): unknown {
  if (value == null) return value;
  if (typeof value === "string") return maskText(value, known);
  if (typeof value !== "object") return value;
  if (depth > 8) return "[too deep]";
  if (Array.isArray(value)) return value.map((v) => maskValue(v, known, depth + 1));
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([k, v]) => [
      k,
      SECRET_KEY.test(k) && v != null && v !== "" ? MASK : maskValue(v, known, depth + 1),
    ]),
  );
}

export function maskHeaders(
  headers: Headers | Record<string, string> | undefined,
  known: readonly string[] = [],
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  const entries = headers instanceof Headers ? [...headers.entries()] : Object.entries(headers);
  for (const [k, v] of entries)
    out[k.toLowerCase()] = SECRET_KEY.test(k) ? MASK : maskText(String(v), known);
  return out;
}

/** Body text: JSON is masked by key, anything else by shape. Truncated so one call cannot fill the table. */
export function maskBody(
  body: string | null | undefined,
  known: readonly string[] = [],
  max = 8000,
): string | null {
  if (body == null || body === "") return null;
  let text = body;
  try {
    text = JSON.stringify(maskValue(JSON.parse(body), known));
  } catch {
    text = maskText(body, known);
  }
  return text.length > max ? `${text.slice(0, max)}... (truncated)` : text;
}

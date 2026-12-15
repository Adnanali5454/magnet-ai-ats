/** Identifier redaction for logs and titles: e-mail addresses, phone numbers and ids never go to a log line. */
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE = /(?<![\w])(?:\+?\d[\d\s().-]{8,}\d)(?![\w])/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

export function redactIds(text: string): string {
  return text.replace(EMAIL, "[email]").replace(UUID, "[id]").replace(PHONE, "[phone]");
}
export function redactError(e: unknown): string {
  return redactIds(e instanceof Error ? e.message : String(e)).slice(0, 300);
}

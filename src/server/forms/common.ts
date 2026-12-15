/** Shared bits for Magnet Forms server code: slugs, settings, definitions in and out of the database, limits. */
import { randomBytes, createHash, createHmac, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { formVersions, forms } from "../db/schema";
import { AtsError, E } from "../ats/ctx";
import {
  FormDefinitionSchema,
  FormSettingsSchema,
  type FormDefinition,
  type FormSettings,
} from "@/lib/forms/types";
import { sanitiseCss } from "@/lib/forms/css";

export type FormRow = typeof forms.$inferSelect;
export type VersionRow = typeof formVersions.$inferSelect;

export const RESERVED_SLUGS = new Set([
  "new",
  "embed",
  "api",
  "admin",
  "preview",
  "assets",
  "static",
  "t",
  "j",
]);
export const SLUG = /^[a-z0-9][a-z0-9-]{2,60}$/;
export const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "form";
export const randomSuffix = () => randomBytes(4).toString("hex").slice(0, 6);

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const newToken = () => randomBytes(24).toString("base64url");
/**
 * The secret in a person's resume link, derived from the response id and a server secret so the recovery message can rebuild the link
 * without storing the secret. Only its hash is stored. Unguessable without the server secret.
 */
export function resumeToken(responseId: string): string {
  const key = process.env.SESSION_SECRET ?? process.env.APP_ENCRYPTION_KEY;
  if (!key) throw new Error("SESSION_SECRET is not set");
  return createHmac("sha256", key)
    .update(`magnet:form-resume:${responseId}`)
    .digest("base64url")
    .slice(0, 32);
}
/** The A/B variant a visitor was given, signed so a visitor cannot pick a side or shift the counts. Cookie value `A.<signature>`. */
const variantSig = (slug: string, v: string) => {
  const key = process.env.SESSION_SECRET ?? process.env.APP_ENCRYPTION_KEY;
  if (!key) throw new Error("SESSION_SECRET is not set");
  return createHmac("sha256", key)
    .update(`magnet:form-variant:${slug}:${v}`)
    .digest("base64url")
    .slice(0, 22);
};
export const variantCookieName = (slug: string) =>
  `mfv_${slug.replace(/[^a-z0-9]/g, "").slice(0, 24)}`;
export const signVariant = (slug: string, v: "A" | "B") => `${v}.${variantSig(slug, v)}`;
export function readVariantCookie(
  slug: string,
  cookieHeader: string | null | undefined,
): "A" | "B" | null {
  if (!cookieHeader) return null;
  const m = new RegExp(`(?:^|; )${variantCookieName(slug)}=([AB])\\.([A-Za-z0-9_-]{22})`).exec(
    cookieHeader,
  );
  if (!m) return null;
  const want = Buffer.from(variantSig(slug, m[1]));
  const got = Buffer.from(m[2]);
  return want.length === got.length && timingSafeEqual(want, got) ? (m[1] as "A" | "B") : null;
}
export const variantSetCookie = (slug: string, v: "A" | "B") =>
  `${variantCookieName(slug)}=${signVariant(slug, v)}; Path=/; Max-Age=2592000; SameSite=Lax; HttpOnly`;

/**
 * When a visitor opened the form, signed, so a single POST with no saved response can still be timed. Cookie `<ms>.<signature>`; a missing,
 * old or forged stamp reads as null.
 */
const stampSig = (slug: string, ms: string) => {
  const key = process.env.SESSION_SECRET ?? process.env.APP_ENCRYPTION_KEY;
  if (!key) throw new Error("SESSION_SECRET is not set");
  return createHmac("sha256", key)
    .update(`magnet:form-stamp:${slug}:${ms}`)
    .digest("base64url")
    .slice(0, 22);
};
export const stampCookieName = (slug: string) =>
  `mfs_${slug.replace(/[^a-z0-9]/g, "").slice(0, 24)}`;
export const stampSetCookie = (slug: string, now = Date.now()) =>
  `${stampCookieName(slug)}=${now}.${stampSig(slug, String(now))}; Path=/; Max-Age=86400; SameSite=Lax; HttpOnly`;
export function readStamp(slug: string, cookieHeader: string | null | undefined): number | null {
  if (!cookieHeader) return null;
  const m = new RegExp(`(?:^|; )${stampCookieName(slug)}=(\\d{10,14})\\.([A-Za-z0-9_-]{22})`).exec(
    cookieHeader,
  );
  if (!m) return null;
  const want = Buffer.from(stampSig(slug, m[1]));
  const got = Buffer.from(m[2]);
  return want.length === got.length && timingSafeEqual(want, got) ? Number(m[1]) : null;
}

export const TOKEN_SHAPE = /^[A-Za-z0-9_-]{32}$/;

export function parseSettings(raw: unknown): FormSettings {
  const r = FormSettingsSchema.safeParse(raw ?? {});
  return r.success ? r.data : FormSettingsSchema.parse({});
}

/** Parses a stored or submitted definition. Custom CSS is rewritten to the safe subset every time. */
export function parseDefinition(raw: unknown): { def: FormDefinition; cssRemoved: string[] } {
  const r = FormDefinitionSchema.safeParse(raw);
  if (!r.success) {
    const first = r.error.issues[0];
    throw new AtsError(
      400,
      "invalid_request",
      `The form is not valid: ${first.path.join(".") || "form"}: ${first.message}`,
      r.error.flatten(),
    );
  }
  const def = r.data;
  const css = sanitiseCss(def.theme.customCss);
  def.theme = { ...def.theme, customCss: css.css || undefined };
  return { def, cssRemoved: css.removed };
}
export function readDefinition(raw: unknown): FormDefinition {
  const r = FormDefinitionSchema.safeParse(raw);
  if (!r.success)
    throw E.conflict("This form version is damaged. Open it in the builder and save it again.");
  return r.data;
}

export const num = (n: string, d: number) =>
  Number(process.env[n]) > 0 ? Number(process.env[n]) : d;
export const formsLimits = () => ({
  startPerIp: num("FORMS_START_PER_IP", 20), // new partial responses per 10 minutes
  savePerIp: num("FORMS_SAVE_PER_IP", 240), // saves per 10 minutes
  savePerResponse: num("FORMS_SAVE_PER_RESPONSE", 400), // saves per response, ever
  submitPerIp: num("FORMS_SUBMIT_PER_IP", 10),
  submitPerEmail: num("FORMS_SUBMIT_PER_EMAIL", 4),
  uploadPerIp: num("FORMS_UPLOAD_PER_IP", 30),
  slotsPerIp: num("FORMS_SLOTS_PER_IP", 60),
  viewsPerIp: num("FORMS_VIEWS_PER_IP", 120), // counted page views per 10 minutes
  maxFileBytes: num("FORMS_MAX_FILE_MB", 10) * 1024 * 1024,
  maxMediaBytes: num("FORMS_MAX_MEDIA_MB", 50) * 1024 * 1024,
  maxBodyBytes: num("FORMS_MAX_BODY_KB", 200) * 1024,
  windowMs: 10 * 60_000,
});
/** Minimum plausible time for a person to fill a form (milliseconds per answered question). Faster looks like a script. */
export const minMsPerAnswer = () =>
  process.env.FORMS_MIN_MS_PER_ANSWER !== undefined && process.env.FORMS_MIN_MS_PER_ANSWER !== ""
    ? Number(process.env.FORMS_MIN_MS_PER_ANSWER)
    : 250;

export const linkedinEnabled = () => (process.env.FORMS_LINKEDIN_IMPORT ?? "off") === "on";

export async function loadForm(db: Db, workspaceId: string, id: string): Promise<FormRow> {
  const [f] = await db
    .select()
    .from(forms)
    .where(and(eq(forms.id, id), eq(forms.workspaceId, workspaceId)));
  if (!f) throw E.notFound("No such form");
  return f;
}
export async function versionOf(
  db: Db,
  formId: string,
  variant: string,
  status: "draft" | "published",
) {
  const [v] = await db
    .select()
    .from(formVersions)
    .where(
      and(
        eq(formVersions.formId, formId),
        eq(formVersions.variant, variant),
        eq(formVersions.status, status),
      ),
    );
  return v ?? null;
}

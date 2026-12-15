/** Careers site settings and the workspace the public site serves. Public values only: nothing here is secret. */
import { eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { workspaces } from "../db/schema";
import { appUrl } from "../env";
import { getSetting, setSetting } from "../services/settings";
import { z } from "zod";
import { audit, need, type Actor } from "../ats/ctx";
import { INTERNAL_WORKSPACE_SLUG } from "../services/bootstrap";

export interface SiteConfig {
  workspaceId: string;
  companyName: string;
  companyUrl: string;
  logoUrl: string | null;
  tagline: string;
  grievanceEmail: string;
  /** origin that public links, feeds, sitemap and structured data use (no trailing slash) */
  baseUrl: string;
  applyEmailDomain: string;
  accent: string;
}

export const SITE_KEYS = [
  "company_name",
  "company_url",
  "logo_url",
  "tagline",
  "grievance_email",
  "apply_email_domain",
  "accent",
] as const;

export function careersBaseUrl(): string {
  return (process.env.CAREERS_PUBLIC_URL || appUrl()).replace(/\/$/, "");
}
export const careersHostPrefix = () =>
  (process.env.CAREERS_HOST_PREFIX ?? "careers.").toLowerCase();

let wsCache: { slug: string; id: string; at: number } | undefined;
export async function publicWorkspaceId(db: Db): Promise<string | null> {
  const slug = process.env.CAREERS_WORKSPACE || INTERNAL_WORKSPACE_SLUG;
  if (wsCache && wsCache.slug === slug && Date.now() - wsCache.at < 60_000) return wsCache.id;
  const [w] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.slug, slug));
  if (!w) return null;
  wsCache = { slug, id: w.id, at: Date.now() };
  return w.id;
}

const okUrl = (v: string | null | undefined, fallback: string) =>
  v && /^https?:\/\/[^\s<>"']+$/i.test(v) ? v : fallback;

export async function siteConfig(db: Db, workspaceId?: string): Promise<SiteConfig> {
  const wsId = workspaceId ?? (await publicWorkspaceId(db));
  if (!wsId) throw new Error("No workspace for the careers site");
  const get = async (k: string) => (await getSetting(db, wsId, `careers.${k}`)) || null;
  const base = careersBaseUrl();
  const accent = await get("accent");
  return {
    workspaceId: wsId,
    companyName: (await get("company_name")) || "the company",
    companyUrl: okUrl(await get("company_url"), "https://www.example.com"),
    logoUrl: okUrl(await get("logo_url"), "") || null,
    tagline: (await get("tagline")) || "Come build with us",
    grievanceEmail:
      (await get("grievance_email")) || process.env.CAREERS_GRIEVANCE_EMAIL || "hr@example.com",
    baseUrl: base,
    applyEmailDomain:
      (await get("apply_email_domain")) ||
      process.env.CAREERS_APPLY_EMAIL_DOMAIN ||
      new URL(base).hostname.replace(/^careers\./, "").replace(/^localhost$/, "example.test"),
    accent: accent && /^#[0-9a-fA-F]{6}$/.test(accent) ? accent : "#001f31",
  };
}

// ---- staff: read and change the public settings ------------------------------------------------------------------------------------

export const SiteSettingsInput = z.object({
  company_name: z.string().min(1).max(80).optional(),
  company_url: z.string().url().max(200).optional(),
  logo_url: z.union([z.string().url().max(300), z.literal("")]).optional(),
  tagline: z.string().max(140).optional(),
  grievance_email: z.string().email().max(200).optional(),
  apply_email_domain: z
    .string()
    .regex(/^[a-z0-9.-]{3,100}$/)
    .optional(),
  accent: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  dry_run: z.boolean().optional(),
});

export async function getSiteSettings(actor: Actor) {
  need(actor, "careers.manage");
  const c = await siteConfig(actor.db, actor.workspaceId);
  return {
    company_name: c.companyName,
    company_url: c.companyUrl,
    logo_url: c.logoUrl ?? "",
    tagline: c.tagline,
    grievance_email: c.grievanceEmail,
    apply_email_domain: c.applyEmailDomain,
    accent: c.accent,
    public_url: `${c.baseUrl}/careers`,
    feeds: ["/feeds/jobs.json", "/feeds/jobs.xml", "/feeds/indeed.xml", "/sitemap.xml"].map(
      (p) => `${c.baseUrl}${p}`,
    ),
    careers_host_prefix: careersHostPrefix(),
  };
}

export async function setSiteSettings(actor: Actor, input: z.infer<typeof SiteSettingsInput>) {
  need(actor, "careers.manage");
  const { dry_run, ...values } = input;
  const keys = Object.keys(values) as (keyof typeof values)[];
  if (dry_run) return { dry_run: true, would: "update the careers settings", changes: keys };
  for (const k of keys)
    await setSetting(actor.db, actor.workspaceId, `careers.${k}`, String(values[k] ?? ""), {
      userId: actor.userId ?? undefined,
    });
  await audit(actor, "careers.settings_changed", "careers_settings", actor.workspaceId, undefined, {
    keys,
  });
  return { dry_run: false, ...(await getSiteSettings(actor)) };
}

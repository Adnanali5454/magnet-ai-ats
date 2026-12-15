/** Offer settings kept in the settings table: approval chain, expiry, the owner switch that hires on signature, decision link lifetime. */
import { parseIn } from "./parse";
import { z } from "zod";
import { E, audit, need, type Actor } from "../ats/ctx";
import { getSetting, setSetting } from "../services/settings";
import { ROLE_KEYS } from "@/lib/roles";
import { DEFAULT_OFFER_CHAIN } from "@/lib/offers";
import type { Db } from "../db/client";

export const ChainStep = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/),
  label: z.string().min(1).max(60),
  role: z.enum(ROLE_KEYS),
});
export type OfferChainStep = z.infer<typeof ChainStep>;

export const OfferSettings = z.object({
  /** HR approves every offer by default. Magnet Admin can add more steps (plan 1A #11). At least one step must be HR (magnet_admin). */
  chain: z.array(ChainStep).min(1).max(5),
  /** days an offer stays open after it is sent */
  expiry_days: z.number().int().min(1).max(60),
  /** owner switch, off by default: a signed offer moves the application to Hired by itself (logged as an automation rule) */
  auto_hire_on_signed: z.boolean(),
  /** hours a Teams approve or reject link works */
  decision_link_hours: z.number().int().min(1).max(168),
  company_name: z.string().min(1).max(80),
});
export type OfferSettingsT = z.infer<typeof OfferSettings>;

export const OFFER_SETTING_DEFAULTS: OfferSettingsT = {
  chain: DEFAULT_OFFER_CHAIN.map((s) => ({ ...s })) as OfferChainStep[],
  expiry_days: 7,
  auto_hire_on_signed: false,
  decision_link_hours: 72,
  company_name: "the company",
};
const KEY = "offers.settings";

export async function getOfferSettings(db: Db, workspaceId: string): Promise<OfferSettingsT> {
  const raw = await getSetting(db, workspaceId, KEY);
  if (!raw) return OFFER_SETTING_DEFAULTS;
  try {
    const p = OfferSettings.partial().safeParse(JSON.parse(raw));
    if (p.success) return { ...OFFER_SETTING_DEFAULTS, ...p.data };
  } catch {
    /* fall through */
  }
  return OFFER_SETTING_DEFAULTS;
}

export async function saveOfferSettings(actor: Actor, patch: Partial<OfferSettingsT>) {
  need(actor, "settings.manage");
  const before = await getOfferSettings(actor.db, actor.workspaceId);
  const next = parseIn(OfferSettings, { ...before, ...patch });
  if (!next.chain.some((s) => s.role === "magnet_admin"))
    throw E.invalid("HR (Magnet Admin) must approve every offer. Keep an HR step in the chain.");
  await setSetting(actor.db, actor.workspaceId, KEY, JSON.stringify(next), {
    userId: actor.userId ?? undefined,
  });
  await audit(actor, "offer.settings_changed", "settings", KEY, before, next);
  return next;
}

/** Routing, quiet hours, rate caps and prices for the hub. One row per workspace; defaults apply until a Magnet Admin saves. */
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { commsSettings, connectors } from "../db/schema";
import { E, audit, need, type Actor } from "../ats/ctx";
import { allDefinitions, getDefinition } from "../connectors/registry";
import "../connectors/definitions";
import { isProduction } from "../env";
import { CHANNELS, type Channel } from "./common";

export const DEFAULT_FAILOVER: Record<Channel, string[]> = {
  whatsapp: ["gupshup", "msg91", "spur", "sigmo"],
  sms: ["msg91", "sigmo"],
  email: ["microsoft_365"],
};
export const DEFAULT_QUIET = {
  enabled: true,
  start: "21:00",
  end: "09:00",
  timezone: "Asia/Kolkata",
};
export const DEFAULT_CAPS: Record<string, { perMinute: number; perDay: number }> = {
  gupshup: { perMinute: 120, perDay: 20000 },
  msg91: { perMinute: 120, perDay: 20000 },
  spur: { perMinute: 60, perDay: 5000 },
  sigmo: { perMinute: 60, perDay: 5000 },
  microsoft_365: { perMinute: 30, perDay: 10000 },
  console_messaging: { perMinute: 100000, perDay: 10000000 },
};
export const DEFAULT_PRICES: Record<Channel, number> = { whatsapp: 0.8, sms: 0.2, email: 0.01 };

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24 hour time like 21:00");
const Tz = z.string().refine((v) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: v });
    return true;
  } catch {
    return false;
  }
}, "Unknown time zone");

export const SettingsInput = z.object({
  failover: z
    .object({
      whatsapp: z.array(z.string().max(40)).max(8),
      sms: z.array(z.string().max(40)).max(8),
      email: z.array(z.string().max(40)).max(8),
    })
    .partial()
    .optional(),
  quiet_hours: z
    .object({ enabled: z.boolean(), start: HHMM, end: HHMM, timezone: Tz })
    .partial()
    .optional(),
  rate_caps: z
    .record(
      z.string().max(40),
      z.object({
        perMinute: z.number().int().min(1).max(100000),
        perDay: z.number().int().min(1).max(10000000),
      }),
    )
    .optional(),
  prices: z
    .object({
      whatsapp: z.number().min(0).max(100),
      sms: z.number().min(0).max(100),
      email: z.number().min(0).max(100),
    })
    .partial()
    .optional(),
});
export type SettingsInput = z.infer<typeof SettingsInput>;

export interface CommsConfig {
  failover: Record<Channel, string[]>;
  quietHours: typeof DEFAULT_QUIET;
  rateCaps: Record<string, { perMinute: number; perDay: number }>;
  prices: Record<Channel, number>;
}

export async function loadConfig(db: Db, workspaceId: string): Promise<CommsConfig> {
  const [r] = await db
    .select()
    .from(commsSettings)
    .where(eq(commsSettings.workspaceId, workspaceId));
  const f = (r?.failover ?? {}) as Partial<Record<Channel, string[]>>;
  return {
    failover: {
      whatsapp: f.whatsapp ?? DEFAULT_FAILOVER.whatsapp,
      sms: f.sms ?? DEFAULT_FAILOVER.sms,
      email: f.email ?? DEFAULT_FAILOVER.email,
    },
    quietHours: { ...DEFAULT_QUIET, ...((r?.quietHours ?? {}) as object) },
    rateCaps: { ...DEFAULT_CAPS, ...((r?.rateCaps ?? {}) as object) },
    prices: { ...DEFAULT_PRICES, ...((r?.prices ?? {}) as object) },
  };
}

/** Providers that can carry this channel, in the order the settings give, and that a person has switched on. In development the console provider is the last resort. */
export async function activeProviders(
  db: Db,
  workspaceId: string,
  channel: Channel,
  cfg?: CommsConfig,
) {
  const config = cfg ?? (await loadConfig(db, workspaceId));
  const rows = await db.select().from(connectors).where(eq(connectors.workspaceId, workspaceId));
  const on = new Set(rows.filter((r) => r.enabled).map((r) => r.type));
  const order = [...config.failover[channel]];
  if (!isProduction() && !order.includes("console_messaging")) order.push("console_messaging");
  return order.filter((id) => {
    if (id === "console_messaging" && isProduction()) return false;
    const def = getDefinition(id);
    return !!def?.channels?.[channel] && on.has(id);
  });
}

export async function settingsView(db: Db, workspaceId: string) {
  const c = await loadConfig(db, workspaceId);
  const rows = await db.select().from(connectors).where(eq(connectors.workspaceId, workspaceId));
  const providers = allDefinitions()
    .filter((d) => d.channels && CHANNELS.some((ch) => d.channels?.[ch]))
    .map((d) => {
      const r = rows.find((x) => x.type === d.id);
      return {
        id: d.id,
        name: d.name,
        channels: CHANNELS.filter((ch) => d.channels?.[ch]),
        enabled: r?.enabled ?? false,
        status: r?.status ?? "off",
        availability: d.availability,
        verified: d.endpointsVerified,
        webhook: !!d.inboundWebhook,
      };
    });
  return {
    failover: c.failover,
    quiet_hours: c.quietHours,
    rate_caps: c.rateCaps,
    prices: c.prices,
    providers,
  };
}

export async function saveSettings(
  actor: Actor,
  input: SettingsInput,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "comms.admin", "Only a Magnet Admin changes message routing");
  const cur = await loadConfig(actor.db, actor.workspaceId);
  for (const ch of CHANNELS)
    for (const id of input.failover?.[ch] ?? []) {
      const d = getDefinition(id);
      if (!d?.channels?.[ch]) throw E.invalid(`${id} cannot carry ${ch}`);
    }
  const next = {
    failover: { ...cur.failover, ...(input.failover ?? {}) },
    quietHours: { ...cur.quietHours, ...(input.quiet_hours ?? {}) },
    rateCaps: { ...cur.rateCaps, ...(input.rate_caps ?? {}) },
    prices: { ...cur.prices, ...(input.prices ?? {}) },
  };
  if (opts.dryRun) return { dry_run: true, would_save: next };
  await actor.db
    .insert(commsSettings)
    .values({
      workspaceId: actor.workspaceId,
      failover: next.failover,
      quietHours: next.quietHours,
      rateCaps: next.rateCaps,
      prices: next.prices,
      updatedBy: actor.userId,
    })
    .onConflictDoUpdate({
      target: commsSettings.workspaceId,
      set: {
        failover: next.failover,
        quietHours: next.quietHours,
        rateCaps: next.rateCaps,
        prices: next.prices,
        updatedBy: actor.userId,
        updatedAt: new Date(),
      },
    });
  await audit(actor, "comms.settings_saved", "comms_settings", actor.workspaceId, cur, next);
  return settingsView(actor.db, actor.workspaceId);
}

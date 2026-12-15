/** Ask Magnet settings (Settings > Ask Magnet): on or off, per person limits, and which allowed tools are switched off. The model is the `chat` model of the AI settings. */
import { z } from "zod";
import type { Db } from "../db/client";
import { getSetting, setSetting } from "../services/settings";

export const AskConfigSchema = z.object({
  enabled: z.boolean(),
  /** US dollars one person may spend on Ask Magnet per day; 0 means no cap. Mock AI costs nothing. */
  perUserDailyUsd: z.number().min(0).max(1000),
  /** messages one person may send per minute */
  perMinute: z.number().int().min(1).max(120),
  /** names from the fixed allowlist that are switched off */
  disabledTools: z.array(z.string().max(80)).max(60),
});
export type AskConfig = z.infer<typeof AskConfigSchema>;
export const DEFAULT_ASK: AskConfig = {
  enabled: true,
  perUserDailyUsd: 2,
  perMinute: 12,
  disabledTools: [],
};
const KEY = "ask.config";

export async function getAskConfig(db: Db, workspaceId: string): Promise<AskConfig> {
  const raw = await getSetting(db, workspaceId, KEY);
  if (!raw) return DEFAULT_ASK;
  try {
    return { ...DEFAULT_ASK, ...AskConfigSchema.partial().parse(JSON.parse(raw)) };
  } catch {
    return DEFAULT_ASK;
  }
}
export async function saveAskConfig(
  db: Db,
  workspaceId: string,
  config: AskConfig,
  userId?: string,
) {
  await setSetting(db, workspaceId, KEY, JSON.stringify(AskConfigSchema.parse(config)), { userId });
}

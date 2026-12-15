/**
 * The on/off switch of a capture channel. A channel takes in or processes anything only when BOTH its own switch (capture_channels.enabled,
 * on by default) and its connector are on. Receivers reject, and events recorded before the switch-off are parked (status "parked", not
 * counted as overdue) and picked up again by the sweep once the channel is open. The dashboard reads the same rule (health.ts).
 */
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client";
import { captureChannels, captureEvents, connectors } from "../db/schema";
import { CHANNELS, type Channel } from "./common";

/** Which connector types a channel depends on (any one of them being on is enough). */
export const CHANNEL_CONNECTORS: Record<Channel, string[]> = {
  mailbox: ["microsoft_365", "google_workspace"],
  meta: ["meta"],
  linkedin: ["linkedin"],
  whatsapp: ["gupshup"],
  paste: [],
  sheets: ["google_sheets", "excel_online"],
};

/** Tests and demos that replace the provider (a stand-in mailbox or sheet adapter) skip the connector half of the check. */
const bypass = new Set<Channel>();
export const setConnectorBypass = (c: Channel, on: boolean) =>
  on ? bypass.add(c) : bypass.delete(c);

export interface Gate {
  open: boolean;
  reason?: string;
}

/** `types` narrows the connectors that count (the one a mailbox provider or a sync uses). */
export async function channelGate(
  db: Db,
  workspaceId: string,
  channel: Channel,
  types?: string[],
): Promise<Gate> {
  const [row] = await db
    .select({ enabled: captureChannels.enabled })
    .from(captureChannels)
    .where(and(eq(captureChannels.workspaceId, workspaceId), eq(captureChannels.channel, channel)));
  if (row && !row.enabled) return { open: false, reason: "The channel is switched off" };
  const want = types ?? CHANNEL_CONNECTORS[channel];
  if (!want.length || bypass.has(channel)) return { open: true };
  const rows = await db
    .select({ enabled: connectors.enabled })
    .from(connectors)
    .where(and(eq(connectors.workspaceId, workspaceId), inArray(connectors.type, want)));
  if (!rows.some((r) => r.enabled))
    return { open: false, reason: "The connector is not set up or is switched off" };
  return { open: true };
}

/** Put an event aside without losing it. Only events nobody is working on. */
export async function parkEvent(db: Db, id: string, reason: string): Promise<boolean> {
  const rows = await db
    .update(captureEvents)
    .set({
      status: "parked",
      lastError: reason.slice(0, 300),
      lockedAt: null,
      updatedAt: new Date(),
    })
    .where(and(eq(captureEvents.id, id), inArray(captureEvents.status, ["received", "failed"])))
    .returning({ id: captureEvents.id });
  return rows.length > 0;
}

/** Events parked on a channel that is open again go back to "received" so the sweep runs them. Returns their ids. */
export async function unparkOpenChannels(db: Db): Promise<string[]> {
  const groups = await db
    .selectDistinct({ workspaceId: captureEvents.workspaceId, channel: captureEvents.channel })
    .from(captureEvents)
    .where(eq(captureEvents.status, "parked"));
  const ids: string[] = [];
  for (const g of groups) {
    if (!(CHANNELS as readonly string[]).includes(g.channel)) continue;
    const ch = g.channel as Channel;
    if (!(await channelGate(db, g.workspaceId, ch)).open) continue;
    const rows = await db
      .update(captureEvents)
      .set({ status: "received", lastError: null, nextAttemptAt: null, updatedAt: new Date() })
      .where(
        and(
          eq(captureEvents.workspaceId, g.workspaceId),
          eq(captureEvents.channel, g.channel),
          eq(captureEvents.status, "parked"),
        ),
      )
      .returning({ id: captureEvents.id });
    ids.push(...rows.map((r) => r.id));
  }
  return ids;
}

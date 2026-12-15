/**
 * One transactional e-mail straight through the hub's e-mail channel, without the queue. For messages a person just asked for and that carry
 * a one-time secret (the sign-in link and code): the hub queue stores every message body, and a code must not sit in a table, so nothing is
 * queued, stored or retried later. The same rules as the sender otherwise: the e-mail providers a person switched on, in the failover order of
 * the settings, each provider's rate cap, and the opt-out list.
 *
 * Opt-outs: a marketing-only opt-out never blocks this (it is not marketing). A block on the e-mail channel or on all channels does, as for every
 * other transactional message. The caller decides what to tell the person; this function never pretends: it says what happened.
 */
import { randomUUID } from "node:crypto";
import type { Db } from "../db/client";
import { buildContext } from "../connectors/instance";
import { getDefinition } from "../connectors/registry";
import { isSuppressed } from "./consent";
import { releaseSlot, reserveSlot } from "./dispatch";
import { activeProviders, loadConfig } from "./settings";

export type DirectEmailResult =
  | { sent: true; provider: string }
  | { sent: false; reason: "no_email_channel" | "opted_out" | "failed"; detail?: string };

export async function sendDirectEmail(
  db: Db,
  workspaceId: string,
  m: { to: string; subject: string; body: string },
): Promise<DirectEmailResult> {
  if (
    await isSuppressed(db, workspaceId, {
      channel: "email",
      address: m.to,
      purpose: "transactional",
    })
  )
    return { sent: false, reason: "opted_out" };
  const cfg = await loadConfig(db, workspaceId);
  const order = await activeProviders(db, workspaceId, "email", cfg);
  if (!order.length) return { sent: false, reason: "no_email_channel" };
  const errors: string[] = [];
  for (const provider of order) {
    const fn = getDefinition(provider)?.channels?.email;
    if (!fn) continue;
    const now = new Date();
    const cap = cfg.rateCaps[provider];
    if (cap && !(await reserveSlot(db, workspaceId, provider, cap, now))) {
      errors.push(`${provider}: at its sending limit`);
      continue;
    }
    try {
      const ctx = await buildContext(db, workspaceId, provider);
      await fn(ctx, {
        channel: "email",
        to: [m.to],
        subject: m.subject,
        body: m.body,
        params: { clientRef: randomUUID() },
      });
      return { sent: true, provider };
    } catch (e) {
      if (cap) await releaseSlot(db, workspaceId, provider, now);
      errors.push(`${provider}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200));
    }
  }
  return { sent: false, reason: "failed", detail: errors.join("; ") };
}

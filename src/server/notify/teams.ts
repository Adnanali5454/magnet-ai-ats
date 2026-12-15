/**
 * Teams notifications to a channel, a group chat or one person (plan 7.12, 8.2 row 2). Reuses the Phase 4 approach: an Adaptive Card posted
 * to a Teams Workflows (Power Automate) webhook through the SSRF guarded sender. Three webhook addresses live in the Microsoft 365
 * connector: the ops channel (`teams_webhook_url`), a group chat flow and a "message a person" flow. The person flow receives the
 * recipient's e-mail address in `recipient` so one flow can serve everyone.
 * UNVERIFIED against a real tenant: the Workflows webhook accepts the `message` + `attachments` shape used by the offers cards; the
 * extra `recipient` and `chat` fields are ignored unless the flow reads them (docs/AUTOMATIONS.md).
 */
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { connectors } from "../db/schema";
import { readCredentials } from "../connectors/instance";
import { log } from "../log";
import { safeRequest } from "../webhooks/ssrf";

export type TeamsTarget = "ops" | "group" | "person";
export interface TeamsMessage {
  target: TeamsTarget;
  /** e-mail address of the person, for target "person" */
  recipient?: string;
  /** a label of the group chat, for target "group" (the flow may route by it) */
  chat?: string;
  title: string;
  text: string;
  facts?: { title: string; value: string }[];
  link?: { title: string; url: string };
}
export interface TeamsSend {
  delivered: boolean;
  via: "teams" | "log" | "dry_run";
  reason?: string;
}

const CRED: Record<TeamsTarget, string> = {
  ops: "teams_webhook_url",
  group: "teams_group_webhook_url",
  person: "teams_person_webhook_url",
};

export function textCard(m: TeamsMessage) {
  return {
    type: "message",
    ...(m.recipient ? { recipient: m.recipient } : {}),
    ...(m.chat ? { chat: m.chat } : {}),
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            { type: "TextBlock", size: "Medium", weight: "Bolder", wrap: true, text: m.title },
            { type: "TextBlock", wrap: true, text: m.text },
            ...(m.facts?.length ? [{ type: "FactSet", facts: m.facts }] : []),
          ],
          ...(m.link
            ? { actions: [{ type: "Action.OpenUrl", title: m.link.title, url: m.link.url }] }
            : {}),
        },
      },
    ],
  };
}

export async function sendTeams(
  db: Db,
  workspaceId: string,
  m: TeamsMessage,
  opts: { dryRun?: boolean } = {},
): Promise<TeamsSend> {
  if (m.target === "person" && !m.recipient)
    return { delivered: false, via: "log", reason: "Say which person to message" };
  if (opts.dryRun) return { delivered: false, via: "dry_run" };
  try {
    const [c] = await db
      .select()
      .from(connectors)
      .where(and(eq(connectors.workspaceId, workspaceId), eq(connectors.type, "microsoft_365")));
    if (!c?.enabled)
      return { delivered: false, via: "log", reason: "Microsoft 365 is not switched on" };
    const url = (await readCredentials(db, c.id))[CRED[m.target]];
    if (!url)
      return { delivered: false, via: "log", reason: `No Teams address set for ${m.target}` };
    const r = await safeRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(textCard(m)),
      timeoutMs: 8000,
    });
    if (r.status >= 300)
      return { delivered: false, via: "log", reason: `Teams answered HTTP ${r.status}` };
    return { delivered: true, via: "teams" };
  } catch (e) {
    log.warn("teams message failed", {
      reason: e instanceof Error ? e.message.slice(0, 120) : "?",
    });
    return {
      delivered: false,
      via: "log",
      reason: e instanceof Error ? e.message.slice(0, 200) : "failed",
    };
  }
}

/**
 * Teams notification adapter for offers. Builds an Adaptive Card (never with pay) and posts it to the "Teams ops chat webhook" of the
 * Microsoft 365 connector. The buttons are plain links (Action.OpenUrl) to one-time decision pages, so nothing changes until a signed-in
 * person confirms. Posting uses the same SSRF guarded sender as the ops alerts.
 * UNVERIFIED: Microsoft is retiring the old Office 365 connector webhooks; the Workflows (Power Automate) webhook accepts this
 * `message` + `attachments` shape. Check with the real tenant before relying on it (docs/OFFERS.md).
 */
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { connectors } from "../db/schema";
import { readCredentials } from "../connectors/instance";
import { log } from "../log";
import { safeRequest } from "../webhooks/ssrf";

export interface ApprovalCardInput {
  offerCode: string;
  role: string;
  jobTitle: string;
  candidateName: string;
  joiningDate: string | null;
  stepLabel: string;
  requestedBy: string;
  approveUrl: string;
  rejectUrl: string;
  openUrl: string;
  /** "reminder" changes the heading only */
  kind?: "request" | "reminder";
}

const fact = (title: string, value: string) => ({ title, value });

export function approvalCard(i: ApprovalCardInput) {
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            {
              type: "TextBlock",
              size: "Medium",
              weight: "Bolder",
              wrap: true,
              text:
                i.kind === "reminder"
                  ? `Reminder: offer ${i.offerCode} is waiting for ${i.stepLabel}`
                  : `Offer ${i.offerCode} needs your approval (${i.stepLabel})`,
            },
            {
              type: "FactSet",
              facts: [
                fact("Candidate", i.candidateName),
                fact("Role", i.role),
                fact("Job", i.jobTitle),
                fact("Joining date", i.joiningDate ?? "Not set"),
                fact("Asked by", i.requestedBy),
              ],
            },
            {
              type: "TextBlock",
              wrap: true,
              isSubtle: true,
              text: "Pay details are not shown here. Open the offer after you sign in to Magnet.",
            },
          ],
          actions: [
            { type: "Action.OpenUrl", title: "Approve", url: i.approveUrl, style: "positive" },
            { type: "Action.OpenUrl", title: "Reject", url: i.rejectUrl, style: "destructive" },
            { type: "Action.OpenUrl", title: "Open the offer", url: i.openUrl },
          ],
        },
      },
    ],
  };
}

export function resultCard(i: { offerCode: string; text: string; openUrl: string }) {
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            { type: "TextBlock", weight: "Bolder", wrap: true, text: `Offer ${i.offerCode}` },
            { type: "TextBlock", wrap: true, text: i.text },
          ],
          actions: [{ type: "Action.OpenUrl", title: "Open the offer", url: i.openUrl }],
        },
      },
    ],
  };
}

export interface TeamsResult {
  delivered: boolean;
  via: "teams" | "log";
  reason?: string;
}

export async function postTeamsCard(
  db: Db,
  workspaceId: string,
  payload: unknown,
): Promise<TeamsResult> {
  try {
    const [c] = await db
      .select()
      .from(connectors)
      .where(and(eq(connectors.workspaceId, workspaceId), eq(connectors.type, "microsoft_365")));
    if (!c?.enabled)
      return { delivered: false, via: "log", reason: "Microsoft 365 is not switched on" };
    const url = (await readCredentials(db, c.id)).teams_webhook_url;
    if (!url) return { delivered: false, via: "log", reason: "no Teams webhook set" };
    const r = await safeRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      timeoutMs: 8000,
    });
    if (r.status >= 300)
      return { delivered: false, via: "log", reason: `Teams answered HTTP ${r.status}` };
    return { delivered: true, via: "teams" };
  } catch (e) {
    log.warn("teams card failed", { reason: e instanceof Error ? e.message.slice(0, 120) : "?" });
    return {
      delivered: false,
      via: "log",
      reason: e instanceof Error ? e.message.slice(0, 200) : "failed",
    };
  }
}

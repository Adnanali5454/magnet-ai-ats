/**
 * The thin interface automations use to message a candidate. The communication hub (Phase 6 part A) adopts it later by calling
 * `setWorkflowMessenger`: it checks opt-outs and consent, sends on the channel, and can tell whether a key was already used.
 * The default implementation uses the existing candidate message system and the capture suppression list as they are.
 */
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { candidates, consents } from "../db/schema";
import { aadCandidate, decField } from "../ats/pii";
import { isSuppressed } from "../capture/suppression";
import { sendCandidateMessage, type CandidateChannel } from "../messaging/candidate-message";

export interface SendRequest {
  workspaceId: string;
  candidateId: string;
  channel: CandidateChannel;
  subject?: string;
  body: string;
  template: string;
  /** the provider must treat a repeated key as the same message */
  idempotencyKey: string;
}
export type SendOutcome =
  | { status: "sent"; provider: string }
  | { status: "suppressed" | "no_consent" | "no_address" | "do_not_contact"; reason: string };

export interface WorkflowMessenger {
  send(db: Db, req: SendRequest): Promise<SendOutcome>;
  /** true when this key was already delivered (asked after a crash with an unknown outcome) */
  wasSent(key: string): Promise<boolean>;
}

const recentKeys = new Map<string, true>();
const defaultMessenger: WorkflowMessenger = {
  async wasSent(key) {
    return recentKeys.has(key);
  },
  async send(db, req) {
    const [c] = await db
      .select()
      .from(candidates)
      .where(and(eq(candidates.id, req.candidateId), eq(candidates.workspaceId, req.workspaceId)));
    if (!c || c.status === "anonymised" || c.status === "do_not_contact")
      return { status: "do_not_contact", reason: "This person asked not to be contacted" };
    const address =
      req.channel === "email"
        ? decField(c.emailEnc, aadCandidate(c.id, "email"))
        : decField(c.phoneEnc, aadCandidate(c.id, "phone"));
    if (!address) return { status: "no_address", reason: `No ${req.channel} contact on file` };
    if (await isSuppressed(db, req.workspaceId, req.channel, address))
      return { status: "suppressed", reason: "This person opted out on this channel" };
    if (req.channel !== "email") {
      const [wa] = await db
        .select()
        .from(consents)
        .where(and(eq(consents.candidateId, c.id), eq(consents.purpose, "whatsapp")))
        .orderBy(desc(consents.createdAt))
        .limit(1);
      if (!wa?.given || wa.withdrawnAt)
        return { status: "no_consent", reason: "No WhatsApp or SMS consent" };
    }
    if (recentKeys.has(req.idempotencyKey)) return { status: "sent", provider: "already" };
    const r = await sendCandidateMessage({
      channel: req.channel,
      to: address,
      subject: req.subject,
      body: req.body,
      template: req.template,
    });
    recentKeys.set(req.idempotencyKey, true);
    if (recentKeys.size > 5000) recentKeys.delete(recentKeys.keys().next().value as string);
    return { status: "sent", provider: r.provider };
  },
};

let current: WorkflowMessenger = defaultMessenger;
export const getWorkflowMessenger = () => current;
export function setWorkflowMessenger(m: WorkflowMessenger | null): void {
  current = m ?? defaultMessenger;
}

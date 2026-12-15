/**
 * Messages to candidates (application received, later: interview invites, updates). A provider registry like the sign-in messages:
 * `console` prints in development; real e-mail (Microsoft 365 through HRIS) and WhatsApp/SMS providers (Gupshup, MSG91) register
 * themselves when their connectors arrive (Phase 6). Nothing is ever sent unless the caller has the right consent.
 */
import { getDb, type Db } from "../db/client";
import { isSuppressed } from "../comms/consent";
import { isProduction } from "../env";

export type CandidateChannel = "email" | "whatsapp" | "sms";
export interface CandidateMessage {
  channel: CandidateChannel;
  to: string; // e-mail address or E.164 phone number
  subject?: string;
  body: string;
  /** what the message is about, for logs and templates: application_received, ... */
  template: string;
  /**
   * Who is being written to. The opt-out list of the communication hub is read before anything goes out. Give the workspace and the candidate
   * when you have them; without a workspace the address alone is checked in every workspace. `purpose` defaults to transactional (about the
   * person's own application): a marketing-only opt-out does not stop those, a STOP or a channel block does.
   */
  workspaceId?: string | null;
  candidateId?: string | null;
  purpose?: "transactional" | "outreach" | "marketing";
}
export type CandidateSendReason =
  "no_provider" | "no_email_channel" | "channel_not_supported" | "opted_out" | "failed";
export interface CandidateMessageProvider {
  id: string;
  channels: readonly CandidateChannel[];
  /** a provider that returns nothing is taken to have sent; `{ sent: false, reason }` says why not */
  send(m: CandidateMessage): Promise<void | { sent: false; reason: CandidateSendReason }>;
}

const providers = new Map<string, CandidateMessageProvider>();
export const sentCandidateMessages: CandidateMessage[] = []; // dev and tests read the last messages here
export const registerCandidateMessageProvider = (p: CandidateMessageProvider) =>
  providers.set(p.id, p);

registerCandidateMessageProvider({
  id: "console",
  channels: ["email", "whatsapp", "sms"],
  async send(m) {
    sentCandidateMessages.push(m);
    if (sentCandidateMessages.length > 100) sentCandidateMessages.shift();
    // in production the console provider only logs that nothing real was sent
    console.log(
      `[magnet candidate message${isProduction() ? " NOT SENT (no provider set)" : ""}] ${m.channel} ${m.template}`,
    );
  },
});

/** E-mail through the Communication hub's e-mail channel (plain text, at once, no queue). The default in production. */
registerCandidateMessageProvider({
  id: "email",
  channels: ["email"],
  async send(m) {
    const db = getDb();
    const { publicWorkspaceId } = await import("../careers/site");
    const ws = m.workspaceId ?? (await publicWorkspaceId(db));
    if (!ws) return { sent: false, reason: "no_email_channel" };
    const { sendDirectEmail } = await import("../comms/direct");
    const r = await sendDirectEmail(db, ws, {
      to: m.to,
      subject: m.subject ?? "A message from the company",
      body: m.body,
    });
    return r.sent ? undefined : { sent: false, reason: r.reason };
  },
});

export interface CandidateSendResult {
  sent: boolean;
  provider: string;
  /** set when nothing was sent because the person (or address) is on the opt-out list */
  blocked?: "opted_out";
  /** set whenever `sent` is false: why nothing went out. Callers that must not pretend (sign-in, portal links) show it. */
  reason?: CandidateSendReason;
}

export async function sendCandidateMessage(
  m: CandidateMessage,
  opts: { db?: Db } = {},
): Promise<CandidateSendResult> {
  // The opt-out list is read here, for every caller, right before the provider. If it cannot be read the message is not sent.
  if (
    await isSuppressed(opts.db ?? getDb(), m.workspaceId ?? null, {
      candidateId: m.candidateId ?? null,
      channel: m.channel,
      address: m.to,
      purpose: m.purpose ?? "transactional",
    })
  )
    return { sent: false, provider: "none", blocked: "opted_out" };
  const id = process.env.CANDIDATE_MESSAGE_PROVIDER || (isProduction() ? "email" : "console");
  const p = providers.get(id);
  if (!p) throw new Error(`Unknown candidate message provider "${id}"`);
  if (!p.channels.includes(m.channel))
    return { sent: false, provider: id, reason: "channel_not_supported" };
  // the console provider only logs; in production that is "nothing was sent", and the result says so
  if (id === "console" && isProduction()) {
    await p.send(m);
    return { sent: false, provider: id, reason: "no_provider" };
  }
  const r = await p.send(m);
  if (r && r.sent === false) return { sent: false, provider: id, reason: r.reason };
  return { sent: true, provider: id };
}

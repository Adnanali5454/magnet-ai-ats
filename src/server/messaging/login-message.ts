/**
 * Sending sign-in messages (magic link + 6 digit code) to candidates. A provider registry.
 *  - `email`: the Communication hub's e-mail channel (Microsoft 365 or any e-mail provider a Magnet Admin switched on), plain text, sent at once
 *    and never queued or stored (src/server/comms/direct.ts). This is the default in production.
 *  - `console`: prints the message for development and tests. It is refused in production, so a misconfigured server never pretends to have sent a code.
 * `LOGIN_MESSAGE_PROVIDER` picks one. The result always says what happened: `sent: false` carries a reason and the caller must tell the person.
 */
import { getDb } from "../db/client";
import { isProduction } from "../env";
import { log } from "../log";

export interface LoginMessage {
  to: string; // email address
  link: string;
  code: string;
  expiresInMinutes: number;
}

export type LoginSendReason = "no_provider" | "no_email_channel" | "opted_out" | "failed";
export type LoginSendResult =
  { sent: true; provider: string } | { sent: false; provider: string; reason: LoginSendReason };

export interface LoginMessageProvider {
  id: string;
  /** a provider that returns nothing is taken to have sent */
  send(message: LoginMessage): Promise<void | LoginSendResult>;
}

const providers = new Map<string, LoginMessageProvider>();
export const sentToConsole: LoginMessage[] = []; // kept in memory in dev and tests so a test or the dev can read the last code

export function registerLoginMessageProvider(p: LoginMessageProvider) {
  providers.set(p.id, p);
}

registerLoginMessageProvider({
  id: "console",
  async send(m) {
    if (isProduction())
      return { sent: false, provider: "console", reason: "no_provider" } satisfies LoginSendResult;
    sentToConsole.push(m);
    if (sentToConsole.length > 50) sentToConsole.shift();
    console.log(
      `[magnet login message] to ${m.to}: code ${m.code}, link ${m.link} (valid ${m.expiresInMinutes} min)`,
    );
  },
});

export const loginEmailText = (m: LoginMessage) =>
  `Hello,\n\nYour Magnet sign-in code is ${m.code}\n\nOr open this link: ${m.link}\n\nThe code and the link work once and expire in ${m.expiresInMinutes} minutes. If you did not ask to sign in, ignore this message.\n`;

registerLoginMessageProvider({
  id: "email",
  async send(m) {
    const db = getDb();
    const { publicWorkspaceId } = await import("../careers/site");
    const ws = await publicWorkspaceId(db);
    if (!ws) return { sent: false, provider: "email", reason: "no_email_channel" };
    const { sendDirectEmail } = await import("../comms/direct");
    const r = await sendDirectEmail(db, ws, {
      to: m.to,
      subject: "Your Magnet sign-in code",
      body: loginEmailText(m),
    });
    return r.sent
      ? { sent: true, provider: `email:${r.provider}` }
      : { sent: false, provider: "email", reason: r.reason };
  },
});

/** The provider id in use: the environment decides; without it production uses the hub's e-mail channel and development prints to the console. */
export const loginProviderId = () =>
  process.env.LOGIN_MESSAGE_PROVIDER || (isProduction() ? "email" : "console");

export async function sendLoginMessage(message: LoginMessage): Promise<LoginSendResult> {
  const id = loginProviderId();
  const p = providers.get(id);
  if (!p) throw new Error(`Unknown login message provider "${id}"`);
  try {
    const r = await p.send(message);
    return r ?? { sent: true, provider: id };
  } catch (e) {
    log.error("login message failed", {
      provider: id,
      error: e instanceof Error ? e.message : String(e),
    });
    return { sent: false, provider: id, reason: "failed" };
  }
}

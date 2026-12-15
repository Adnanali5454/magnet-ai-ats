/**
 * Reading one e-mail the way a careful person would, with no model involved: is it a machine (auto reply, bounce, newsletter, our own
 * mail coming back), is it spam, which job did the candidate mean (per-job alias), did a colleague forward it, which attachment is the
 * resume. Everything in a mail is untrusted data: nothing here runs it, follows its links or lets it choose a tool.
 */
import type { MailAddress, MailAttachment, MailMessage } from "./types";

const AUTO_SUBJECT =
  /^\s*(automatic reply|auto[- ]?reply|autoreply|out of (the )?office|undeliverable|delivery (status|failure)|mail delivery|returned mail|failure notice|delivery has failed|vacation)/i;
const MACHINE_LOCAL =
  /^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|bounce[sd]?|notifications?)([+._-]|$)/i;

export interface Guard {
  skip: boolean;
  reason?: string;
  kind?: "auto_reply" | "loop" | "spam" | "blocked" | "list";
}

export interface GuardConfig {
  mailbox?: string;
  aliasPrefix: string;
  aliasDomain?: string;
  blockedSenders: string[];
}

const h = (m: MailMessage, k: string) => (m.headers[k] ?? "").toLowerCase();

/**
 * True when the From address is proven: the provider says so, or the receiving server's own Authentication-Results (the topmost
 * header, kept by the adapters) reports dmarc=pass. A bare From header proves nothing.
 */
export function senderAuthenticated(m: MailMessage): boolean {
  if (m.senderAuthenticated === true) return true;
  if (m.senderAuthenticated === false) return false;
  return /\bdmarc=pass\b/.test(h(m, "authentication-results"));
}

/** Free mail providers: many unrelated candidates share these domains, so they have no per-domain cap. */
export const FREE_MAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "yahoo.in",
  "yahoo.co.in",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "icloud.com",
  "rediffmail.com",
  "protonmail.com",
  "proton.me",
]);

/** Auto replies, bounces, mailing lists, our own mail, spam. Returns the reason in plain words for the dashboard. */
export function guardMail(m: MailMessage, c: GuardConfig): Guard {
  const from = m.from?.email.toLowerCase() ?? "";
  if (!from) return { skip: true, kind: "spam", reason: "No sender address" };
  // loop: mail from our own mailbox or its aliases, or mail we marked
  const own = [c.mailbox?.toLowerCase()].filter(Boolean) as string[];
  const [local, domain] = from.split("@");
  if (
    own.includes(from) ||
    (c.aliasDomain &&
      domain === c.aliasDomain &&
      (local === c.aliasPrefix || local.startsWith(`${c.aliasPrefix}+`))) ||
    m.headers["x-magnet-loop"]
  )
    return { skip: true, kind: "loop", reason: "Mail from our own mailbox (loop guard)" };
  if (c.blockedSenders.includes(from) || c.blockedSenders.includes(`@${domain}`))
    return { skip: true, kind: "blocked", reason: "Sender is on the block list" };
  const auto = h(m, "auto-submitted");
  if (auto && auto !== "no")
    return { skip: true, kind: "auto_reply", reason: "Automatic reply (Auto-Submitted)" };
  if (
    m.headers["x-autoreply"] ||
    m.headers["x-autorespond"] ||
    m.headers["x-auto-response-suppress"]
  )
    return { skip: true, kind: "auto_reply", reason: "Automatic reply" };
  if (/^(bulk|junk|auto_reply|list)$/.test(h(m, "precedence")))
    return { skip: true, kind: "list", reason: `Bulk mail (Precedence: ${h(m, "precedence")})` };
  if (m.headers["list-id"] || m.headers["list-unsubscribe"])
    return { skip: true, kind: "list", reason: "Mailing list or newsletter" };
  if (h(m, "content-type").includes("multipart/report") || MACHINE_LOCAL.test(local))
    return { skip: true, kind: "auto_reply", reason: "Bounce or system sender" };
  if (AUTO_SUBJECT.test(m.subject))
    return { skip: true, kind: "auto_reply", reason: "Out of office or bounce subject" };
  if (h(m, "x-spam-flag") === "yes" || /^yes/.test(h(m, "x-spam-status")))
    return { skip: true, kind: "spam", reason: "Marked as spam by the mail server" };
  const scl = Number(h(m, "x-ms-exchange-organization-scl"));
  if (Number.isFinite(scl) && scl >= 5)
    return { skip: true, kind: "spam", reason: `Spam confidence level ${scl}` };
  const auth = h(m, "authentication-results");
  if (/dmarc=fail/.test(auth) || (/spf=fail/.test(auth) && /dkim=fail/.test(auth)))
    return {
      skip: true,
      kind: "spam",
      reason: "Sender could not be verified (DMARC or SPF and DKIM failed)",
    };
  // a link farm: many links, no file, no words about a job
  const links = (m.bodyText.match(/https?:\/\//g) ?? []).length;
  if (links >= 6 && !m.attachments.some((a) => !a.inline))
    return { skip: true, kind: "spam", reason: "Many links and no attachment" };
  return { skip: false };
}

export interface AliasHit {
  /** the full lower case address that was written to */
  address: string;
  /** job code guesses, longest first: jobs+job-0007-linkedin gives JOB-0007-LINKEDIN, JOB-0007, JOB */
  codes: { code: string; channel?: string }[];
}

/** Addresses the mail was sent to that look like our per-job aliases (jobs+JOB-0007@example.com, jobs+job-0007-linkedin@example.com). */
export function aliasHits(
  m: MailMessage,
  c: Pick<GuardConfig, "aliasPrefix" | "aliasDomain">,
): AliasHit[] {
  const addrs = [
    ...m.to.map((a) => a.email),
    ...m.cc.map((a) => a.email),
    ...["delivered-to", "x-original-to", "envelope-to"].map((k) => m.headers[k]).filter(Boolean),
  ];
  const out: AliasHit[] = [];
  const seen = new Set<string>();
  for (const raw of addrs) {
    const a = raw
      .toLowerCase()
      .trim()
      .replace(/^.*<|>.*$/g, "");
    if (seen.has(a)) continue;
    seen.add(a);
    const [local, domain] = a.split("@");
    if (!local || !domain) continue;
    if (c.aliasDomain && domain !== c.aliasDomain) continue;
    const mm = new RegExp(`^${c.aliasPrefix.replace(/[.]/g, "\\.")}[+._-](.{2,60})$`).exec(local);
    if (!mm) continue;
    const parts = mm[1].split("-");
    const codes: AliasHit["codes"] = [];
    for (let n = parts.length; n >= 1; n--)
      codes.push({
        code: parts.slice(0, n).join("-").toUpperCase(),
        channel: n < parts.length ? parts.slice(n).join("-") : undefined,
      });
    out.push({ address: a, codes });
  }
  return out;
}

const FWD_SUBJECT = /^\s*(fwd?|fw|forwarded)\s*:/i;
const FWD_MARK =
  /(-{3,}\s*forwarded message\s*-{3,}|begin forwarded message:|-{3,}\s*original message\s*-{3,}|^from:\s.+\n(sent|date):\s)/im;

export interface Forward {
  forwarded: boolean;
  original?: MailAddress;
}

/** A colleague forwarding a candidate's mail. Only trusted when the sender is staff (checked by the caller). */
export function readForward(m: MailMessage): Forward {
  const forwarded = FWD_SUBJECT.test(m.subject) || FWD_MARK.test(m.bodyText);
  if (!forwarded) return { forwarded: false };
  const idx = m.bodyText.search(FWD_MARK);
  const tail = idx >= 0 ? m.bodyText.slice(idx) : m.bodyText;
  const line = /^\s*(?:\*\*)?from:?(?:\*\*)?\s*(.+)$/im.exec(tail);
  if (!line) return { forwarded: true };
  const a = parseAddress(line[1]);
  return { forwarded: true, original: a ?? undefined };
}

export function parseAddress(s: string): MailAddress | null {
  const mm = /^\s*"?([^"<]*?)"?\s*<\s*([^>\s]+@[^>\s]+)\s*>\s*$/.exec(s);
  if (mm) return { name: mm[1].trim() || undefined, email: mm[2].toLowerCase() };
  const bare = /([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/i.exec(s);
  return bare ? { email: bare[1].toLowerCase() } : null;
}

/** A display name worth passing as the candidate's name: two words, letters only. Otherwise the resume decides. */
export function usableName(name?: string): string | undefined {
  const n = (name ?? "")
    .replace(/\s*\(.*?\)\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!/^[\p{L}][\p{L} .'-]{1,60}$/u.test(n)) return undefined;
  return n.split(" ").length >= 2 && !/@|\d/.test(n) ? n : undefined;
}

export function nameFromEmail(email: string): string {
  const local = email.split("@")[0].replace(/[+].*$/, "");
  const words = local.split(/[._-]+/).filter((w) => /^[a-z]+$/i.test(w));
  return (words.length ? words : [local])
    .map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

const DOC_EXT = /\.(pdf|docx?|rtf|odt|txt|html?)$/i;
const IMG_EXT = /\.(jpe?g|png|heic)$/i;
const NOISE = /^(image\d*|outlook-.*|logo.*|signature.*|~.*|unnamed|att\d*|inline.*)\./i;
const CV_WORD = /(cv|resume|r[eé]sum[eé]|curriculum|profile)/i;
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** Resume-like attachments, best first. Signatures, logos and inline pictures never count. */
export function resumeAttachments(m: MailMessage): MailAttachment[] {
  const ok = m.attachments.filter((a) => {
    if (a.size < 200 || a.size > MAX_ATTACHMENT_BYTES) return false;
    if (a.inline && !DOC_EXT.test(a.name)) return false;
    if (DOC_EXT.test(a.name)) return !NOISE.test(a.name);
    return IMG_EXT.test(a.name) && a.size > 50_000 && !NOISE.test(a.name);
  });
  const score = (a: MailAttachment) =>
    (CV_WORD.test(a.name) ? 100 : 0) +
    (DOC_EXT.test(a.name) ? 10 : 0) +
    Math.min(a.size / 100_000, 5);
  return ok.sort((a, b) => score(b) - score(a));
}

/** The note a candidate wrote: no quoted replies, no signature, no forwarded block, at most 5,000 characters. */
export function coverNoteOf(body: string): string {
  const lines: string[] = [];
  for (const l of body.replace(/\r/g, "").split("\n")) {
    if (/^\s*>/.test(l)) continue;
    if (/^--\s*$/.test(l) || /^on .{5,80} wrote:\s*$/i.test(l) || FWD_MARK.test(l)) break;
    lines.push(l);
  }
  return lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 5000);
}

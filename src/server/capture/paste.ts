/**
 * Paste capture: a recruiter pastes one profile or resume, a stack of them, or many lines ("Name, email, phone"). Magnet reads the text with
 * simple rules (no model, so a pasted page can never give it instructions), shows a preview, and only after the recruiter confirms does each
 * entry go through the same intake as every other channel. Anything unsure lands in the intake Review screen.
 */
import type { Actor } from "../ats/ctx";
import { E, audit, need, uuidOr404 } from "../ats/ctx";
import { toE164 } from "../ai/rule-extract";
import type { Db } from "../db/client";
import { PermanentError, sha } from "./common";
import { blindSafeNotes } from "./blind-safe";
import { channelGate } from "./gate";
import { recordEvent, type EventRow } from "./ledger";
import { processEvent, type HandlerResult } from "./process";
import { nameFromEmail, usableName } from "./mailbox/parse";
import { submitCaptured } from "./submit";
import { inArray } from "drizzle-orm";
import { captureEvents } from "../db/schema";
import { captureLinkedinComments } from "./linkedin";

export const MAX_PASTE_CHARS = 500_000;
export const MAX_ENTRIES = 500;

/** No line is read past this many characters, and a line is never matched against a pattern without a bound. */
export const MAX_LINE_CHARS = 2000;
const LOCAL_CHAR = /[A-Za-z0-9._%+-]/;
const DOMAIN_CHAR = /[A-Za-z0-9.-]/;
const MAX_LOCAL = 64;
const MAX_DOMAIN = 255;

/**
 * Linear-time e-mail finder (the usual one-line pattern backtracks quadratically on a long run of letters and dots). Every "@" is checked
 * with a bounded look to each side, so the cost is proportional to the text length.
 */
export function findEmails(
  text: string,
  first = false,
): { email: string; start: number; end: number }[] {
  const out: { email: string; start: number; end: number }[] = [];
  let at = text.indexOf("@");
  let scanned = -1;
  while (at !== -1) {
    let s = at;
    while (s > 0 && at - s < MAX_LOCAL && LOCAL_CHAR.test(text[s - 1])) s--;
    let e = at + 1;
    while (e < text.length && e - at <= MAX_DOMAIN && DOMAIN_CHAR.test(text[e])) e++;
    // trim trailing dots and hyphens, then require a dot and a letters-only ending of 2 or more
    let domain = text.slice(at + 1, e);
    domain = domain.replace(/[.-]+$/, "");
    const tld = /\.([A-Za-z]{2,})$/.exec(domain);
    if (s < at && domain.length > 3 && tld && at > scanned) {
      const end = at + 1 + domain.length;
      out.push({ email: text.slice(s, end), start: s, end });
      scanned = end;
      if (first) return out;
    }
    at = text.indexOf("@", at + 1);
  }
  return out;
}
const hasEmail = (s: string) => findEmails(s, true).length > 0;
const firstEmail = (s: string) => findEmails(s, true)[0]?.email;
const stripEmails = (s: string) => {
  let out = "";
  let from = 0;
  for (const m of findEmails(s)) {
    out += `${s.slice(from, m.start)} `;
    from = m.end;
  }
  return out + s.slice(from);
};
const PHONE = /(?:\+?\d[\d\s().-]{8,16}\d)/g;
const LINKEDIN = /(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[A-Za-z0-9_%-]+\/?/i;

export interface PasteEntry {
  index: number;
  mode: "resume" | "line";
  fullName?: string;
  email?: string;
  phone?: string;
  linkedin?: string;
  text: string;
  problems: string[];
}

const firstPhone = (s: string): string | undefined => {
  for (const m of s.matchAll(PHONE)) {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length >= 10 && digits.length <= 14) return toE164(m[0].trim()) ?? undefined;
  }
};

function lineEntry(line: string, index: number): PasteEntry {
  const email = firstEmail(line)?.toLowerCase();
  const phone = firstPhone(stripEmails(line));
  const linkedin = LINKEDIN.exec(line)?.[0];
  let rest = stripEmails(line).replace(PHONE, " ").replace(LINKEDIN, " ");
  rest = rest
    .replace(/[<>()|;,\t]+/g, " ")
    .replace(/\s[-:]\s/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const name =
    usableName(rest) ?? (rest && /^[\p{L}][\p{L} .'-]{1,60}$/u.test(rest) ? rest : undefined);
  const problems: string[] = [];
  if (!email && !phone) problems.push("No email or phone found");
  if (!name) problems.push(email ? "No name found; made from the email address" : "No name found");
  return {
    index,
    mode: "line",
    fullName: name ?? (email ? nameFromEmail(email) : undefined),
    email,
    phone,
    linkedin,
    text: line,
    problems,
  };
}

/** Contact details sit at the top of a profile. Scanning a bounded head keeps the patterns fast on huge or hostile pastes. */
const HEAD = 20_000;
function blockEntry(block: string, index: number): PasteEntry {
  const head = block.slice(0, HEAD);
  const email = firstEmail(head)?.toLowerCase();
  const phone = firstPhone(stripEmails(head));
  const linkedin = LINKEDIN.exec(head)?.[0];
  const firstLine = head
    .split("\n")
    .map((l) => l.slice(0, MAX_LINE_CHARS).trim())
    .find((l) => l && l.length < 60 && !hasEmail(l));
  const name = usableName(firstLine);
  const problems: string[] = [];
  if (!email && !phone)
    problems.push(
      "No email or phone found; add one before saving or the person cannot be contacted",
    );
  if (!name) problems.push("The name will be read from the text");
  return {
    index,
    mode: "resume",
    fullName: name,
    email,
    phone,
    linkedin,
    text: block.slice(0, 200_000),
    problems,
  };
}

/** Pure parser. */
export function parsePaste(raw: string): { entries: PasteEntry[]; truncated: boolean } {
  const text = raw.replace(/\r/g, "").split("\u0000").join("").slice(0, MAX_PASTE_CHARS);
  const truncated = raw.length > MAX_PASTE_CHARS;
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return { entries: [], truncated };
  // separators are whole lines of --- / === / ***; found line by line so hostile input cannot make a pattern run away
  const separated: string[] = [];
  let cur: string[] = [];
  for (const l of text.split("\n")) {
    if (l.length <= 100 && /^\s*(?:-{3,}|={3,}|\*{3,})\s*$/.test(l)) {
      separated.push(cur.join("\n").trim());
      cur = [];
    } else cur.push(l);
  }
  separated.push(cur.join("\n").trim());
  const blocks = separated.filter(Boolean);
  if (blocks.length > 1)
    return { entries: blocks.slice(0, MAX_ENTRIES).map(blockEntry), truncated };
  const contactLines = lines.filter((l) => l.length < 220 && (hasEmail(l) || firstPhone(l)));
  if (
    lines.length >= 2 &&
    contactLines.length >= Math.ceil(lines.length * 0.7) &&
    lines.every((l) => l.length < 220)
  )
    return {
      entries: lines
        .filter((l) => contactLines.includes(l))
        .slice(0, MAX_ENTRIES)
        .map(lineEntry),
      truncated,
    };
  if (lines.length === 1 && lines[0].length < 220 && (hasEmail(lines[0]) || firstPhone(lines[0]))) {
    return { entries: [lineEntry(lines[0], 0)], truncated };
  }
  return { entries: [blockEntry(text, 0)], truncated };
}

export interface PasteInput {
  text: string;
  source: "paste" | "linkedin_comment";
  jobId?: string | null;
  poolId?: string | null;
}

/** Step 1: show what Magnet read. Nothing is saved. */
export async function previewPaste(actor: Actor, input: PasteInput) {
  need(actor, "candidates.write");
  const { entries, truncated } = parsePaste(input.text);
  return {
    count: entries.length,
    truncated,
    entries: entries.map((e) => ({
      index: e.index,
      mode: e.mode,
      full_name: e.fullName ?? null,
      email: e.email ?? null,
      phone: e.phone ?? null,
      linkedin: e.linkedin ?? null,
      preview: e.text.slice(0, 160),
      problems: e.problems,
    })),
  };
}

/** Step 2: the recruiter confirmed. Each entry goes to the ledger and through intake; the answer lists what happened per entry. */
export async function commitPaste(
  actor: Actor,
  input: PasteInput & { consentConfirmed: boolean; only?: number[] },
  dryRun = false,
  opts: { viaSession?: boolean } = {},
) {
  need(actor, "candidates.write");
  // consent is a person's statement: an agent or an API key may preview and dry-run, never assert it and save
  if (!dryRun && !opts.viaSession)
    throw E.forbidden(
      "Saving pasted people needs a person to confirm consent in the Magnet web app. Agents and API keys can preview or dry-run only.",
    );
  if (!dryRun && !input.consentConfirmed)
    throw E.invalid(
      "Confirm that these people agreed to be contacted, or that you may keep their details for hiring.",
    );
  if (input.jobId) uuidOr404(input.jobId, "job");
  const { entries } = parsePaste(input.text);
  const chosen = input.only ? entries.filter((e) => input.only!.includes(e.index)) : entries;
  if (!chosen.length) throw E.invalid("Nothing to save: no entries were found in the text.");
  if (
    !(await channelGate(actor.db, actor.workspaceId, "paste")).open &&
    input.source !== "linkedin_comment"
  )
    throw E.conflict("Paste capture is switched off in Capture settings.");
  if (dryRun)
    return {
      dry_run: true,
      would: `save ${chosen.length} entr${chosen.length === 1 ? "y" : "ies"} through intake`,
      count: chosen.length,
    };
  if (input.source === "linkedin_comment") {
    const r = await captureLinkedinComments(
      actor.db,
      actor.workspaceId,
      chosen.map((c) => ({ id: `paste:${sha(c.text)}`, text: c.text, author: c.fullName })),
      { jobId: input.jobId ?? null, via: "paste", submittedBy: actor.userId },
    );
    await audit(
      actor,
      "capture.paste_committed",
      "capture_event",
      r.eventIds[0] ?? "-",
      undefined,
      { count: chosen.length, source: input.source },
    );
    return { saved: r.recorded, skipped: r.skipped, events: r.eventIds };
  }
  const batch = sha(input.text).slice(0, 10);
  const ids: string[] = [];
  const fresh = new Set<string>();
  for (const c of chosen) {
    const rec = await recordEvent(actor.db, {
      workspaceId: actor.workspaceId,
      channel: "paste",
      kind: c.mode,
      externalId: `paste:${sha(`${c.text}|${input.jobId ?? ""}|${input.poolId ?? ""}`).slice(0, 32)}`,
      jobId: input.jobId ?? null,
      payload: {
        entry: c,
        job_id: input.jobId ?? null,
        pool_id: input.poolId ?? null,
        submitted_by: actor.userId,
        batch,
      },
    });
    ids.push(rec.id);
    if (rec.fresh) {
      fresh.add(rec.id);
      await processEvent(actor.db, rec.id);
    }
  }
  await audit(actor, "capture.paste_committed", "capture_event", ids[0], undefined, {
    count: chosen.length,
    source: input.source,
  });
  const rows = await actor.db.select().from(captureEvents).where(inArray(captureEvents.id, ids));
  return {
    saved: rows.filter((r) => fresh.has(r.id) && r.status === "done").length,
    duplicates: rows.filter((r) => !fresh.has(r.id) || r.status === "duplicate").length,
    failed: rows.filter((r) => r.status === "failed" || r.status === "dead").length,
    entries: await blindSafeNotes(
      actor.db,
      chosen.map((c, n) => {
        const r = rows.find((x) => x.id === ids[n]);
        return {
          index: c.index,
          status: r?.status ?? "unknown",
          candidate_id: r?.candidateId ?? null,
          note: r?.lastError ?? (r?.result as Record<string, unknown> | null)?.reason ?? null,
        };
      }),
    ),
  };
}

export async function handlePasteEvent(
  _db: Db,
  e: EventRow,
  payload: Record<string, unknown>,
): Promise<HandlerResult> {
  const c = payload.entry as PasteEntry;
  const jobId = (payload.job_id as string | null) ?? null;
  const poolId = jobId ? null : ((payload.pool_id as string | null) ?? null);
  const submittedBy = (payload.submitted_by as string | null) ?? null;
  const common = {
    workspaceId: e.workspaceId,
    channel: "paste" as const,
    externalId: e.externalId,
    jobId,
    poolId,
    submittedBy,
    referrer: "pasted by a recruiter",
    consentChannel: "recruiter_paste",
    consentVersion: "recruiter-added-v1",
  };
  const r =
    c.mode === "resume"
      ? await submitCaptured({
          ...common,
          resume: { filename: "pasted-profile.txt", bytes: new TextEncoder().encode(c.text) },
          fields: { email: c.email, phone: c.phone, linkedin: c.linkedin, fullName: c.fullName },
        })
      : await submitCaptured({
          ...common,
          fields: { fullName: c.fullName, email: c.email, phone: c.phone, linkedin: c.linkedin },
        });
  if (!r.ok) throw new PermanentError(r.error);
  return {
    status: r.duplicate ? "duplicate" : "done",
    candidateId: r.candidateId,
    jobId,
    result: { application_id: r.applicationId, reason: r.reason },
  };
}

/**
 * Browser-safe helpers for the careers site: slugs, the small safe Markdown reader, the channel catalogue and the consent wording.
 * Nothing here trusts its input: text is escaped when rendered (React) or when turned into HTML (`mdToHtml`), links are limited to
 * http, https and mailto, and raw HTML in a job text is shown as text, never run.
 */

/** Removes control characters (keeps tab, line feed and carriage return). */
export const stripControl = (s: string) =>
  Array.from(s)
    .filter((c) => {
      const n = c.charCodeAt(0);
      return !(n < 9 || n === 11 || n === 12 || (n > 13 && n < 32) || n === 127);
    })
    .join("");

export const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "job";

/** /careers/jobs/<title>-<job code>, for example senior-engineer-job-0007. The code at the end is what identifies the job. */
export const jobSlug = (j: { title: string; code: string }) =>
  `${slugify(j.title)}-${j.code.toLowerCase()}`;
/** The job code ("JOB-0007") at the end of a slug, or null. */
export function codeFromSlug(slug: string): string | null {
  const m = /(job-\d{3,8})$/i.exec(slug.trim());
  return m ? m[1].toUpperCase() : null;
}

// ---- safe Markdown ------------------------------------------------------------------------------------------------------------------

export type Inline =
  | { t: "text"; s: string }
  | { t: "b"; c: Inline[] }
  | { t: "i"; c: Inline[] }
  | { t: "a"; href: string; c: Inline[] };
export type Block =
  | { t: "h"; level: 2 | 3 | 4; c: Inline[] }
  | { t: "p"; c: Inline[] }
  | { t: "ul" | "ol"; items: Inline[][] };

export const safeHref = (u: string): string | null => {
  const v = u.trim();
  return /^(https?:\/\/|mailto:)[^\s<>"']+$/i.test(v) ? v : null;
};

export function parseInline(src: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  let i = 0;
  let buf = "";
  const flush = () => {
    if (buf) out.push({ t: "text", s: buf });
    buf = "";
  };
  while (i < src.length) {
    const rest = src.slice(i);
    let m: RegExpExecArray | null;
    if (depth < 3 && (m = /^\*\*([^*\n]+?)\*\*/.exec(rest))) {
      flush();
      out.push({ t: "b", c: parseInline(m[1], depth + 1) });
      i += m[0].length;
    } else if (depth < 3 && (m = /^(?:\*([^*\n]+?)\*|_([^_\n]+?)_)/.exec(rest))) {
      flush();
      out.push({ t: "i", c: parseInline(m[1] ?? m[2], depth + 1) });
      i += m[0].length;
    } else if (depth < 3 && (m = /^\[([^\]\n]{1,200})\]\(([^)\s]{1,500})\)/.exec(rest))) {
      const href = safeHref(m[2]);
      if (href) {
        flush();
        out.push({ t: "a", href, c: parseInline(m[1], depth + 1) });
      } else buf += m[1];
      i += m[0].length;
    } else {
      buf += src[i];
      i++;
    }
  }
  flush();
  return out;
}

export function parseMarkdown(src: string): Block[] {
  const blocks: Block[] = [];
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  let para: string[] = [];
  let list: { t: "ul" | "ol"; items: Inline[][] } | null = null;
  const endPara = () => {
    if (para.length) blocks.push({ t: "p", c: parseInline(para.join(" ")) });
    para = [];
  };
  const endList = () => {
    if (list) blocks.push(list);
    list = null;
  };
  for (const raw of lines.slice(0, 2000)) {
    const line = raw.trimEnd();
    let m: RegExpExecArray | null;
    if (!line.trim()) {
      endPara();
      endList();
    } else if ((m = /^(#{1,4})\s+(.+)$/.exec(line))) {
      endPara();
      endList();
      blocks.push({
        t: "h",
        level: Math.min(4, Math.max(2, m[1].length + 1)) as 2 | 3 | 4,
        c: parseInline(m[2]),
      });
    } else if ((m = /^\s*[-*+]\s+(.+)$/.exec(line))) {
      endPara();
      if (!list || list.t !== "ul") {
        endList();
        list = { t: "ul", items: [] };
      }
      list.items.push(parseInline(m[1]));
    } else if ((m = /^\s*\d+[.)]\s+(.+)$/.exec(line))) {
      endPara();
      if (!list || list.t !== "ol") {
        endList();
        list = { t: "ol", items: [] };
      }
      list.items.push(parseInline(m[1]));
    } else {
      endList();
      para.push(line.trim());
    }
  }
  endPara();
  endList();
  return blocks;
}

export const escapeHtml = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const inlineHtml = (xs: Inline[]): string =>
  xs
    .map((x) =>
      x.t === "text"
        ? escapeHtml(x.s)
        : x.t === "b"
          ? `<strong>${inlineHtml(x.c)}</strong>`
          : x.t === "i"
            ? `<em>${inlineHtml(x.c)}</em>`
            : `<a href="${escapeHtml(x.href)}" rel="nofollow noopener">${inlineHtml(x.c)}</a>`,
    )
    .join("");

/** Safe HTML (only p, h2 to h4, ul, ol, li, strong, em, a) for structured data and feeds. */
export function mdToHtml(src: string): string {
  return parseMarkdown(src)
    .map((b) =>
      b.t === "h"
        ? `<h${b.level}>${inlineHtml(b.c)}</h${b.level}>`
        : b.t === "p"
          ? `<p>${inlineHtml(b.c)}</p>`
          : `<${b.t}>${b.items.map((i) => `<li>${inlineHtml(i)}</li>`).join("")}</${b.t}>`,
    )
    .join("");
}
const inlineText = (xs: Inline[]): string =>
  xs.map((x) => (x.t === "text" ? x.s : inlineText(x.c))).join("");
export function mdToText(src: string): string {
  return parseMarkdown(src)
    .map((b) =>
      b.t === "h" || b.t === "p"
        ? inlineText(b.c)
        : b.items.map((i) => `- ${inlineText(i)}`).join("\n"),
    )
    .join("\n\n");
}

// ---- channels -------------------------------------------------------------------------------------------------------------------------

/** Channels offered in the link builder. `key` is the `src=` value and the source key; `kind` matches sources.kind. */
export const LINK_CHANNELS = [
  { key: "careers_site", name: "Careers site", kind: "careers_site" },
  { key: "linkedin", name: "LinkedIn", kind: "social" },
  { key: "naukri", name: "Naukri", kind: "job_board" },
  { key: "indeed", name: "Indeed", kind: "job_board" },
  { key: "instagram", name: "Instagram", kind: "social" },
  { key: "facebook", name: "Facebook", kind: "social" },
  { key: "whatsapp", name: "WhatsApp", kind: "social" },
  { key: "telegram", name: "Telegram", kind: "social" },
  { key: "email", name: "Email campaign", kind: "email" },
  { key: "referral", name: "Employee referral", kind: "referral" },
  { key: "campus", name: "Campus", kind: "campus" },
  { key: "job_board", name: "Other job board", kind: "job_board" },
] as const;
export const isChannelKey = (k: string) => /^[a-z0-9][a-z0-9_-]{0,39}$/.test(k);
export const isCampaign = (c: string) => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,59}$/.test(c);

// ---- consent -----------------------------------------------------------------------------------------------------------------------

export const RETENTION_STATEMENT =
  "We keep inactive candidate data for 5 years, then anonymise it. HR handles requests to see, correct or delete your data.";

export interface ConsentPurposeDef {
  purpose: "processing" | "talent_pool" | "whatsapp";
  version: string;
  required: boolean;
  label: string;
  body: string;
}
/** Bump `version` whenever the words change: consents store the version the person saw. */
export const CONSENT_PURPOSES: readonly ConsentPurposeDef[] = [
  {
    purpose: "processing",
    version: "careers-processing-2026-10-v1",
    required: true,
    label: "I agree that our company may use my details to consider me for this job.",
    body: `the company will use the details and resume you share to consider your application for this job and to contact you about it. ${RETENTION_STATEMENT}`,
  },
  {
    purpose: "talent_pool",
    version: "careers-talent-pool-2026-10-v1",
    required: false,
    label: "You may also keep my details to consider me for future jobs.",
    body: `the company may keep your profile in its talent pool and contact you about other jobs that may suit you. You can withdraw this at any time. ${RETENTION_STATEMENT}`,
  },
  {
    purpose: "whatsapp",
    version: "careers-whatsapp-2026-10-v1",
    required: false,
    label: "You may send me updates about my application on WhatsApp and SMS.",
    body: "the company may message you about your application on WhatsApp and SMS. Reply STOP at any time to stop these messages. Message rates of your provider may apply.",
  },
] as const;
export const consentDef = (p: string) => CONSENT_PURPOSES.find((c) => c.purpose === p);

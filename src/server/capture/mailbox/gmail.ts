/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Gmail mailbox adapter (Gmail API v1, the connected Google account is the jobs mailbox). Scopes: gmail.readonly to read, gmail.modify to
 * label processed mail. Endpoints follow the Gmail API reference: users.messages.list / get / attachments.get / modify, users.watch (push
 * through Pub/Sub). Fixtures: tests/capture/fixtures/gmail-*.json.
 */
import type { ConnectorContext } from "../../connectors/types";
import { googleAccessToken } from "../../connectors/definitions/google_workspace";
import { parseAddress } from "./parse";
import type { MailAddress, MailboxAdapter, MailMessage, MailRef } from "./types";

const BASE = "https://gmail.googleapis.com/gmail/v1/users/me";
const KEEP = new Set([
  "auto-submitted",
  "x-auto-response-suppress",
  "x-autoreply",
  "x-autorespond",
  "precedence",
  "list-id",
  "list-unsubscribe",
  "x-spam-flag",
  "x-spam-status",
  "authentication-results",
  "content-type",
  "delivered-to",
  "x-original-to",
  "x-magnet-loop",
  "message-id",
]);
const b64url = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
const addrs = (v?: string): MailAddress[] =>
  (v ?? "")
    .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
    .map((x) => parseAddress(x))
    .filter((x): x is MailAddress => !!x);

function walk(
  part: any,
  out: { text: string[]; html: string[]; atts: MailMessage["attachments"] },
) {
  if (!part) return;
  const mime = String(part.mimeType ?? "");
  if (part.filename && part.body?.attachmentId)
    out.atts.push({
      id: part.body.attachmentId,
      name: String(part.filename),
      contentType: mime,
      size: Number(part.body.size ?? 0),
      inline: (part.headers ?? []).some(
        (h: any) => /^content-disposition$/i.test(h.name) && /inline/i.test(h.value),
      ),
    });
  else if (mime === "text/plain" && part.body?.data)
    out.text.push(b64url(part.body.data).toString("utf8"));
  else if (mime === "text/html" && part.body?.data)
    out.html.push(b64url(part.body.data).toString("utf8"));
  for (const p of part.parts ?? []) walk(p, out);
}
const stripHtml = (h: string) =>
  h
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/p>|<\/div>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ");

export function gmailMailbox(ctx: ConnectorContext, mailbox: string): MailboxAdapter {
  let token: string | undefined;
  const auth = async (extra: Record<string, string> = {}) => ({
    authorization: `Bearer ${(token ??= await googleAccessToken(ctx))}`,
    ...extra,
  });
  const get = async (path: string, action: string) =>
    ctx.fetch(`${BASE}${path}`, { headers: await auth() }, { action });
  let labelId: string | undefined;
  return {
    provider: "google",
    address: mailbox,
    async list(since) {
      const out: MailRef[] = [];
      let page = "";
      for (let n = 0; n < 20; n++) {
        const q = encodeURIComponent(`in:inbox after:${Math.floor(since.getTime() / 1000)}`);
        const res = await get(
          `/messages?q=${q}&maxResults=100${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`,
          "mail_list",
        );
        if (res.status >= 400)
          throw new Error(`Google answered HTTP ${res.status} when listing mail`);
        const b = (await res.json()) as any;
        for (const m of b.messages ?? []) out.push({ id: m.id, threadId: m.threadId ?? null });
        page = b.nextPageToken ?? "";
        if (!page) break;
      }
      return out;
    },
    async get(id) {
      const res = await get(`/messages/${encodeURIComponent(id)}?format=full`, "mail_get");
      if (res.status === 404) return null;
      if (res.status >= 400)
        throw new Error(`Google answered HTTP ${res.status} when reading a message`);
      const m = (await res.json()) as any;
      const headers: Record<string, string> = {};
      for (const hd of m.payload?.headers ?? []) {
        const k = String(hd.name ?? "").toLowerCase();
        // Authentication-Results: only the topmost one (added by our own receiving server) counts; a sender can forge lower ones
        if (KEEP.has(k) && !(k === "authentication-results" && headers[k]))
          headers[k] = headers[k] ? `${headers[k]}; ${hd.value}` : String(hd.value ?? "");
      }
      const hv = (k: string) =>
        (m.payload?.headers ?? []).find((x: any) => String(x.name).toLowerCase() === k)?.value as
          string | undefined;
      const out = {
        text: [] as string[],
        html: [] as string[],
        atts: [] as MailMessage["attachments"],
      };
      walk(m.payload, out);
      return {
        id: m.id,
        messageId: hv("message-id") ?? null,
        threadId: m.threadId ?? null,
        receivedAt: new Date(Number(m.internalDate ?? Date.now())),
        subject: hv("subject") ?? "",
        from: addrs(hv("from"))[0] ?? null,
        to: addrs(hv("to")),
        cc: addrs(hv("cc")),
        headers,
        bodyText: out.text.join("\n") || stripHtml(out.html.join("\n")),
        attachments: out.atts,
      };
    },
    async attachment(messageId, attachmentId) {
      const res = await get(
        `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
        "mail_attachment",
      );
      if (res.status >= 400)
        throw new Error(`Google answered HTTP ${res.status} when downloading an attachment`);
      const b = (await res.json()) as any;
      return new Uint8Array(b64url(String(b.data ?? "")));
    },
    async mark(id, outcome) {
      try {
        if (!labelId) {
          const r = await ctx.fetch(
            `${BASE}/labels`,
            {
              method: "POST",
              headers: await auth({ "content-type": "application/json" }),
              body: JSON.stringify({
                name: "Magnet",
                labelListVisibility: "labelShow",
                messageListVisibility: "show",
              }),
            },
            { action: "mail_label" },
          );
          const lb = (await r.json().catch(() => ({}))) as any;
          labelId = lb.id;
          if (!labelId) {
            const l = await get("/labels", "mail_labels");
            labelId = (((await l.json()) as any).labels ?? []).find(
              (x: any) => x.name === "Magnet",
            )?.id;
          }
        }
        if (labelId && outcome === "processed")
          await ctx.fetch(
            `${BASE}/messages/${encodeURIComponent(id)}/modify`,
            {
              method: "POST",
              headers: await auth({ "content-type": "application/json" }),
              body: JSON.stringify({ addLabelIds: [labelId] }),
            },
            { action: "mail_mark" },
          );
      } catch {
        /* needs gmail.modify; labelling is a courtesy */
      }
    },
    async health() {
      const res = await get("/profile", "mail_health");
      if (res.status === 401 || res.status === 403)
        return {
          ok: false,
          message: `Google refused access to the mailbox (HTTP ${res.status}). Reconnect Google Workspace and allow Gmail.`,
        };
      if (res.status >= 400) return { ok: false, message: `Google answered HTTP ${res.status}.` };
      const b = (await res.json()) as any;
      return {
        ok: true,
        message: `Can read ${b.emailAddress ?? mailbox}.`,
        account: b.emailAddress ?? mailbox,
      };
    },
    async subscribe(notificationUrl, clientState) {
      // Gmail push goes through a Pub/Sub topic. notificationUrl here is the topic name (projects/<p>/topics/<t>); the Pub/Sub push
      // subscription that posts to /api/hooks/capture/mailbox?token=... is created in Google Cloud once.
      const res = await ctx.fetch(
        `${BASE}/watch`,
        {
          method: "POST",
          headers: await auth({ "content-type": "application/json" }),
          body: JSON.stringify({ topicName: notificationUrl, labelIds: ["INBOX"] }),
        },
        { action: "mail_watch", mask: [clientState] },
      );
      if (res.status >= 400) throw new Error(`Google refused the watch (HTTP ${res.status})`);
      const b = (await res.json()) as any;
      return {
        id: String(b.historyId ?? ""),
        expiresAt: new Date(Number(b.expiration ?? Date.now() + 6 * 86400_000)),
      };
    },
  };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Microsoft 365 mailbox adapter (Graph, app-only token). Needs the Mail.Read application permission on the shared mailbox (Mail.ReadWrite
 * to tag processed mail). Endpoints follow Microsoft Graph v1.0 docs: messages list with $filter on receivedDateTime, one message with
 * internetMessageHeaders, attachments and /$value, change notification subscriptions. Fixtures: tests/capture/fixtures/graph-*.json.
 */
import type { ConnectorContext } from "../../connectors/types";
import { graphToken } from "../../connectors/definitions/microsoft_365";
import type { MailAddress, MailboxAdapter, MailMessage, MailRef } from "./types";

const BASE = "https://graph.microsoft.com/v1.0";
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
  "x-ms-exchange-organization-scl",
  "authentication-results",
  "content-type",
  "delivered-to",
  "x-original-to",
  "x-magnet-loop",
  "reply-to",
  "message-id",
]);
const addr = (r: any): MailAddress | null =>
  r?.emailAddress?.address
    ? {
        name: r.emailAddress.name || undefined,
        email: String(r.emailAddress.address).toLowerCase(),
      }
    : null;
const list = (a: any): MailAddress[] =>
  Array.isArray(a) ? a.map(addr).filter((x): x is MailAddress => !!x) : [];

export function graphMailbox(ctx: ConnectorContext, mailbox: string): MailboxAdapter {
  const u = `${BASE}/users/${encodeURIComponent(mailbox)}`;
  let token: string | undefined;
  const auth = async (extra: Record<string, string> = {}) => ({
    authorization: `Bearer ${(token ??= await graphToken(ctx))}`,
    ...extra,
  });
  const get = async (url: string, action: string, extra: Record<string, string> = {}) => {
    const res = await ctx.fetch(url, { headers: await auth(extra) }, { action });
    return res;
  };
  return {
    provider: "microsoft",
    address: mailbox,
    async list(since) {
      const out: MailRef[] = [];
      let url: string | null =
        `${u}/mailFolders/inbox/messages?$filter=${encodeURIComponent(`receivedDateTime ge ${since.toISOString()}`)}` +
        `&$orderby=receivedDateTime asc&$top=50&$select=id,internetMessageId,conversationId,receivedDateTime`;
      for (let page = 0; url && page < 20; page++) {
        const res = await get(url, "mail_list", { prefer: 'IdType="ImmutableId"' });
        if (res.status >= 400)
          throw new Error(`Microsoft answered HTTP ${res.status} when listing mail`);
        const b = (await res.json()) as any;
        for (const m of b.value ?? [])
          out.push({
            id: m.id,
            messageId: m.internetMessageId ?? null,
            threadId: m.conversationId ?? null,
            receivedAt: m.receivedDateTime ? new Date(m.receivedDateTime) : null,
          });
        const next: string | undefined = b["@odata.nextLink"];
        url = next && new URL(next).host === "graph.microsoft.com" ? next : null;
      }
      return out;
    },
    async get(id) {
      const res = await get(
        `${u}/messages/${encodeURIComponent(id)}?$select=id,internetMessageId,conversationId,receivedDateTime,subject,from,toRecipients,ccRecipients,body,internetMessageHeaders,hasAttachments`,
        "mail_get",
        { prefer: 'outlook.body-content-type="text", IdType="ImmutableId"' },
      );
      if (res.status === 404) return null;
      if (res.status >= 400)
        throw new Error(`Microsoft answered HTTP ${res.status} when reading a message`);
      const m = (await res.json()) as any;
      const headers: Record<string, string> = {};
      for (const hd of m.internetMessageHeaders ?? []) {
        const k = String(hd.name ?? "").toLowerCase();
        // Authentication-Results: only the topmost one (added by our own receiving server) counts; a sender can forge lower ones
        if (KEEP.has(k) && !(k === "authentication-results" && headers[k]))
          headers[k] = headers[k] ? `${headers[k]}; ${hd.value}` : String(hd.value ?? "");
      }
      let attachments: MailMessage["attachments"] = [];
      if (m.hasAttachments) {
        const ar = await get(
          `${u}/messages/${encodeURIComponent(id)}/attachments?$select=id,name,contentType,size,isInline`,
          "mail_attachments",
        );
        if (ar.status >= 400)
          throw new Error(`Microsoft answered HTTP ${ar.status} when listing attachments`);
        attachments = (((await ar.json()) as any).value ?? []).map((a: any) => ({
          id: a.id,
          name: String(a.name ?? "file"),
          contentType: String(a.contentType ?? ""),
          size: Number(a.size ?? 0),
          inline: !!a.isInline,
        }));
      }
      return {
        id: m.id,
        messageId: m.internetMessageId ?? null,
        threadId: m.conversationId ?? null,
        receivedAt: new Date(m.receivedDateTime),
        subject: String(m.subject ?? ""),
        from: addr(m.from),
        to: list(m.toRecipients),
        cc: list(m.ccRecipients),
        headers,
        bodyText: String(m.body?.content ?? ""),
        attachments,
      };
    },
    async attachment(messageId, attachmentId) {
      const res = await get(
        `${u}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}/$value`,
        "mail_attachment",
      );
      if (res.status >= 400)
        throw new Error(`Microsoft answered HTTP ${res.status} when downloading an attachment`);
      return new Uint8Array(await res.arrayBuffer());
    },
    async mark(id, outcome) {
      // best effort: tag the message so a person sees what Magnet did. Needs Mail.ReadWrite; a refusal is not an error.
      await ctx
        .fetch(
          `${u}/messages/${encodeURIComponent(id)}`,
          {
            method: "PATCH",
            headers: await auth({ "content-type": "application/json" }),
            body: JSON.stringify({
              categories: [outcome === "processed" ? "Magnet: captured" : "Magnet: skipped"],
            }),
          },
          { action: "mail_mark" },
        )
        .catch(() => undefined);
    },
    async health() {
      const res = await get(
        `${u}/mailFolders/inbox?$select=totalItemCount,unreadItemCount`,
        "mail_health",
      );
      if (res.status === 403 || res.status === 401)
        return {
          ok: false,
          message: `Microsoft refused access to ${mailbox} (HTTP ${res.status}). Grant Mail.Read to the app for this mailbox.`,
        };
      if (res.status === 404)
        return { ok: false, message: `Microsoft cannot find the mailbox ${mailbox}.` };
      if (res.status >= 400)
        return { ok: false, message: `Microsoft answered HTTP ${res.status}.` };
      return { ok: true, message: `Can read ${mailbox}.`, account: mailbox };
    },
    async subscribe(notificationUrl, clientState) {
      const expires = new Date(Date.now() + 2 * 24 * 3600_000); // Graph allows up to about 4230 minutes for mail
      const res = await ctx.fetch(
        `${BASE}/subscriptions`,
        {
          method: "POST",
          headers: await auth({ "content-type": "application/json" }),
          body: JSON.stringify({
            changeType: "created",
            notificationUrl,
            resource: `users/${mailbox}/mailFolders('inbox')/messages`,
            expirationDateTime: expires.toISOString(),
            clientState,
          }),
        },
        { action: "mail_subscribe", mask: [clientState] },
      );
      if (res.status >= 400)
        throw new Error(`Microsoft refused the subscription (HTTP ${res.status})`);
      const b = (await res.json()) as any;
      return { id: String(b.id), expiresAt: new Date(b.expirationDateTime ?? expires) };
    },
  };
}

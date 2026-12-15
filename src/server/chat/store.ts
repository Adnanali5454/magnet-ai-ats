/**
 * Ask Magnet history. Titles, messages and cards are encrypted at rest (AES-GCM envelope bound to the row id). A conversation belongs to one
 * person; every read and write here filters on the owner, so no role (not even Magnet Admin) can open someone else's conversation.
 * Conversations are deleted 30 days after the last message.
 */
import { and, asc, desc, eq, lt, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { chatConversations, chatMessages, chatPendingActions } from "../db/schema";
import { E, type Actor } from "../ats/ctx";
import { decryptText, encryptText } from "../security/crypto";
import { redactIds } from "./redact";

export const RETENTION_DAYS = 30;
const DAY = 86_400_000;
const expiry = (from = new Date()) => new Date(from.getTime() + RETENTION_DAYS * DAY);
const aadTitle = (id: string) => `chat_title:${id}`;
const aadMsg = (convId: string) => `chat_msg:${convId}`;

export interface ChatContext {
  kind: "job" | "candidate" | "report" | "page";
  id?: string;
  path?: string;
}
export interface StoredMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  meta: Record<string, unknown>;
  created_at: string;
}

const iso = (d: Date) => d.toISOString();

export async function createConversation(actor: Actor, firstMessage: string, context: ChatContext) {
  const id = (
    await actor.db
      .insert(chatConversations)
      .values({
        workspaceId: actor.workspaceId,
        userId: actor.userId!,
        titleEnc: "pending",
        context: context as never,
        expiresAt: expiry(),
      })
      .returning({ id: chatConversations.id })
  )[0].id;
  const title = redactIds(firstMessage.replace(/\s+/g, " ").trim()).slice(0, 70) || "New chat";
  await actor.db
    .update(chatConversations)
    .set({ titleEnc: encryptText(title, aadTitle(id)) })
    .where(eq(chatConversations.id, id));
  return id;
}

/** The owner's conversation row, or a plain 404 (a stranger's id looks exactly like a missing one). */
export async function ownConversation(actor: Actor, id: string) {
  if (!actor.userId) throw E.forbidden();
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw E.notFound("No such conversation");
  const [c] = await actor.db
    .select()
    .from(chatConversations)
    .where(
      and(
        eq(chatConversations.id, id),
        eq(chatConversations.userId, actor.userId),
        eq(chatConversations.workspaceId, actor.workspaceId),
        sql`${chatConversations.expiresAt} > now()`,
      ),
    );
  if (!c) throw E.notFound("No such conversation");
  return c;
}

export async function addMessage(
  actor: Actor,
  conversationId: string,
  role: "user" | "assistant",
  text: string,
  meta: Record<string, unknown> = {},
) {
  const now = new Date();
  const [m] = await actor.db
    .insert(chatMessages)
    .values({
      conversationId,
      userId: actor.userId!,
      role,
      contentEnc: encryptText(text, aadMsg(conversationId)),
      metaEnc: Object.keys(meta).length
        ? encryptText(JSON.stringify(meta), aadMsg(conversationId))
        : null,
    })
    .returning();
  await actor.db
    .update(chatConversations)
    .set({ lastMessageAt: now, expiresAt: expiry(now) })
    .where(eq(chatConversations.id, conversationId));
  return { id: m.id, created_at: iso(m.createdAt) };
}

export async function listMessages(
  actor: Actor,
  conversationId: string,
  limit = 200,
): Promise<StoredMessage[]> {
  await ownConversation(actor, conversationId);
  const rows = await actor.db
    .select()
    .from(chatMessages)
    .where(
      and(eq(chatMessages.conversationId, conversationId), eq(chatMessages.userId, actor.userId!)),
    )
    .orderBy(asc(chatMessages.createdAt), asc(chatMessages.id))
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    role: r.role as "user" | "assistant",
    text: decryptText(r.contentEnc, aadMsg(conversationId)),
    meta: r.metaEnc
      ? (JSON.parse(decryptText(r.metaEnc, aadMsg(conversationId))) as Record<string, unknown>)
      : {},
    created_at: iso(r.createdAt),
  }));
}

export async function listConversations(actor: Actor, limit = 30) {
  if (!actor.userId) throw E.forbidden();
  const rows = await actor.db
    .select()
    .from(chatConversations)
    .where(
      and(
        eq(chatConversations.userId, actor.userId),
        eq(chatConversations.workspaceId, actor.workspaceId),
        sql`${chatConversations.expiresAt} > now()`,
      ),
    )
    .orderBy(desc(chatConversations.lastMessageAt))
    .limit(limit);
  return rows.map((c) => ({
    id: c.id,
    title: decryptText(c.titleEnc, aadTitle(c.id)),
    context: c.context,
    last_message_at: iso(c.lastMessageAt),
    expires_at: iso(c.expiresAt),
  }));
}

export async function getConversation(actor: Actor, id: string) {
  const c = await ownConversation(actor, id);
  return {
    id: c.id,
    title: decryptText(c.titleEnc, aadTitle(c.id)),
    context: c.context,
    last_message_at: iso(c.lastMessageAt),
    expires_at: iso(c.expiresAt),
    messages: await listMessages(actor, id),
  };
}

export async function deleteConversation(actor: Actor, id: string) {
  await ownConversation(actor, id);
  await actor.db
    .delete(chatConversations)
    .where(and(eq(chatConversations.id, id), eq(chatConversations.userId, actor.userId!)));
  return { deleted: 1 };
}

export async function deleteAllMine(actor: Actor) {
  if (!actor.userId) throw E.forbidden();
  const r = await actor.db
    .delete(chatConversations)
    .where(
      and(
        eq(chatConversations.userId, actor.userId),
        eq(chatConversations.workspaceId, actor.workspaceId),
      ),
    )
    .returning({ id: chatConversations.id });
  return { deleted: r.length };
}

/** Scheduled cleanup (queue job chat.purge). */
export async function chatPurge(db: Db) {
  const gone = await db
    .delete(chatConversations)
    .where(lt(chatConversations.expiresAt, new Date()))
    .returning({ id: chatConversations.id });
  const stale = await db
    .update(chatPendingActions)
    .set({ status: "expired", resolvedAt: new Date() })
    .where(
      and(eq(chatPendingActions.status, "pending"), lt(chatPendingActions.expiresAt, new Date())),
    )
    .returning({ id: chatPendingActions.id });
  return { conversations_deleted: gone.length, cards_expired: stale.length };
}

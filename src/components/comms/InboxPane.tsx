/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, Bot, Check, Languages, Search, Send, ShieldAlert, StickyNote } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Select, fieldCls, when } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { EmptyState } from "@/components/shell/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { app, appPage, qs } from "@/lib/app-api";
import { CANCEL_TEXT, CHANNEL_LABEL, LANGUAGES, timeShort } from "@/lib/comms";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { ChannelIcon, StatusBadge } from "./shared";

function useDebounced<T>(v: T, ms = 300) {
  const [x, setX] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setX(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return x;
}

export function InboxPane() {
  const { data: session } = useSession();
  const roles = session?.user.roles ?? [];
  const canSend = can(roles, "comms.send");
  const qc = useQueryClient();
  const [f, setF] = useState({ status: "", assignee: "", channel: "", search: "", unread: false });
  const search = useDebounced(f.search);
  const [sel, setSel] = useState<string | null>(null);
  const threads = useQuery({
    queryKey: ["comms", "threads", f.status, f.assignee, f.channel, search, f.unread],
    queryFn: () =>
      app<{ threads: any[] }>(
        `/comms/threads${qs({ status: f.status, assignee: f.assignee, channel: f.channel, search, unread: f.unread || undefined })}`,
      ),
    refetchInterval: 15_000,
  });
  const list = useMemo(() => threads.data?.threads ?? [], [threads.data]);
  useEffect(() => {
    if (!sel && list.length) setSel(list[0].id);
  }, [list, sel]);

  return (
    <div className="grid gap-4 lg:grid-cols-[340px_1fr]" data-testid="inbox">
      <section
        aria-label="Conversations"
        className="surface-card flex max-h-[75vh] min-h-[420px] flex-col overflow-hidden"
      >
        <div className="space-y-2 border-b p-3">
          <label className="relative block">
            <span className="sr-only">Search conversations</span>
            <Search
              className="pointer-events-none absolute left-3 top-3 size-4 text-muted-foreground"
              aria-hidden="true"
            />
            <input
              className={`${fieldCls} pl-9`}
              placeholder="Search name or message"
              value={f.search}
              onChange={(e) => setF({ ...f, search: e.target.value })}
            />
          </label>
          <div className="grid grid-cols-3 gap-2">
            <Select
              aria-label="Status"
              value={f.status}
              onChange={(e) => setF({ ...f, status: e.target.value })}
            >
              <option value="">All</option>
              <option value="open">Open</option>
              <option value="pending">Pending</option>
              <option value="closed">Closed</option>
            </Select>
            <Select
              aria-label="Assigned to"
              value={f.assignee}
              onChange={(e) => setF({ ...f, assignee: e.target.value })}
            >
              <option value="">Anyone</option>
              <option value="me">Mine</option>
              <option value="unassigned">No one</option>
            </Select>
            <Select
              aria-label="Channel"
              value={f.channel}
              onChange={(e) => setF({ ...f, channel: e.target.value })}
            >
              <option value="">Any</option>
              <option value="email">Email</option>
              <option value="whatsapp">WhatsApp</option>
              <option value="sms">SMS</option>
            </Select>
          </div>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={f.unread}
              onChange={(e) => setF({ ...f, unread: e.target.checked })}
            />{" "}
            Unread only
          </label>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {threads.isPending ? (
            <li className="p-3">
              <Skeleton className="h-16" />
            </li>
          ) : threads.isError ? (
            <li role="alert" className="p-4 text-sm text-pole-text">
              {(threads.error as Error).message}
            </li>
          ) : !list.length ? (
            <li className="p-6 text-center text-sm text-muted-foreground">
              No conversations match.
            </li>
          ) : (
            list.map((t) => (
              <li key={t.id}>
                <button
                  onClick={() => setSel(t.id)}
                  aria-current={sel === t.id}
                  className={`flex w-full flex-col gap-1 border-b px-3 py-3 text-left hover:bg-muted/50 ${sel === t.id ? "bg-accent" : ""}`}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2 font-semibold">
                      <ChannelIcon
                        channel={t.channel}
                        className="size-4 shrink-0 text-muted-foreground"
                      />
                      <span className="truncate">{t.candidate?.name ?? "Unknown sender"}</span>
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {timeShort(t.last_message_at)}
                    </span>
                  </span>
                  <span className="line-clamp-1 text-xs text-muted-foreground">
                    {t.last_message
                      ? `${t.last_message.direction === "out" ? "You: " : ""}${t.last_message.preview}`
                      : "No messages"}
                  </span>
                  <span className="flex items-center gap-2 text-xs">
                    {t.unread > 0 && <Badge variant="pole">{t.unread} new</Badge>}
                    {t.status !== "open" && <Badge variant="muted">{t.status}</Badge>}
                    {t.assignee && <span className="text-muted-foreground">{t.assignee.name}</span>}
                  </span>
                </button>
              </li>
            ))
          )}
        </ul>
      </section>
      {sel ? (
        <Conversation
          key={sel}
          id={sel}
          canSend={canSend}
          onChanged={() => qc.invalidateQueries({ queryKey: ["comms", "threads"] })}
        />
      ) : (
        <EmptyState
          icon={Send}
          title="Pick a conversation"
          description="Email, WhatsApp and SMS replies from candidates show up here, with their delivery status."
        />
      )}
    </div>
  );
}

function Conversation({
  id,
  canSend,
  onChanged,
}: {
  id: string;
  canSend: boolean;
  onChanged: () => void;
}) {
  const qc = useQueryClient();
  const detail = useQuery({
    queryKey: ["comms", "thread", id],
    queryFn: () => app<any>(`/comms/threads/${id}`),
    refetchInterval: 10_000,
  });
  const users = useQuery({
    queryKey: ["users"],
    queryFn: () => appPage<any>("/users?limit=100"),
    staleTime: 300_000,
  });
  const t = detail.data;
  useEffect(() => {
    if (t?.unread)
      void app(`/comms/threads/${id}/read`, { method: "POST", body: {} })
        .then(onChanged)
        .catch(() => undefined);
  }, [t?.unread, id]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["comms", "thread", id] });
    onChanged();
  };
  const set = useMutation({
    mutationFn: (p: { path: string; body: any }) =>
      app(`/comms/threads/${id}/${p.path}`, { method: "POST", body: p.body }),
    onSuccess: refresh,
    onError: toastError,
  });
  const [tab, setTab] = useState<"reply" | "note">("reply");
  if (detail.isPending) return <Skeleton className="h-96" />;
  if (detail.isError)
    return (
      <p role="alert" className="surface-card p-5 text-sm text-pole-text">
        {(detail.error as Error).message}
      </p>
    );
  const optedOut = t.consent?.channels?.[t.channel]?.opted_out;
  return (
    <section
      aria-label="Conversation"
      className="surface-card flex max-h-[75vh] min-h-[420px] flex-col overflow-hidden"
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b p-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 truncate text-base font-semibold">
            <ChannelIcon channel={t.channel} className="size-4" />
            {t.candidate?.name ?? "Unknown sender"}
            {t.candidate?.blinded && <Badge variant="muted">Blind</Badge>}
          </h2>
          <p className="text-xs text-muted-foreground">
            {CHANNEL_LABEL[t.channel]}
            {t.address ? ` · ${t.address}` : ""}
            {t.applications?.length ? ` · ${t.applications.map((a: any) => a.job).join(", ")}` : ""}
          </p>
        </div>
        {canSend && (
          <div className="flex flex-wrap items-center gap-2">
            <Select
              aria-label="Assign to"
              className="h-8 w-40 text-xs"
              value={t.assignee_id ?? ""}
              onChange={(e) =>
                set.mutate({ path: "assign", body: { user_id: e.target.value || null } })
              }
            >
              <option value="">Not assigned</option>
              {(users.data?.data ?? []).map((u: any) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Status"
              className="h-8 w-28 text-xs"
              value={t.status}
              onChange={(e) => set.mutate({ path: "status", body: { status: e.target.value } })}
            >
              <option value="open">Open</option>
              <option value="pending">Pending</option>
              <option value="closed">Closed</option>
            </Select>
          </div>
        )}
      </header>
      {(optedOut || t.candidate?.status === "do_not_contact") && (
        <p
          role="status"
          className="flex items-center gap-2 border-b bg-pole/10 px-3 py-2 text-sm text-pole-text"
        >
          <Ban className="size-4" aria-hidden="true" />
          {t.candidate?.status === "do_not_contact"
            ? "This candidate is marked do not contact."
            : "This person opted out of messages. Nothing can be sent to them."}
        </p>
      )}
      <Messages t={t} onChanged={refresh} canSend={canSend} />
      {canSend && (
        <div className="border-t p-3">
          <div role="tablist" aria-label="Reply or note" className="mb-2 flex gap-1">
            <button
              role="tab"
              aria-selected={tab === "reply"}
              onClick={() => setTab("reply")}
              className={`rounded-md px-3 py-1 text-sm font-semibold ${tab === "reply" ? "bg-accent text-primary-text" : "text-muted-foreground"}`}
            >
              Reply
            </button>
            <button
              role="tab"
              aria-selected={tab === "note"}
              onClick={() => setTab("note")}
              className={`flex items-center gap-1 rounded-md px-3 py-1 text-sm font-semibold ${tab === "note" ? "bg-accent text-primary-text" : "text-muted-foreground"}`}
            >
              <StickyNote className="size-3.5" aria-hidden="true" /> Internal note
            </button>
          </div>
          {tab === "reply" ? (
            <Composer t={t} blocked={!!optedOut} onSent={refresh} />
          ) : (
            <NoteBox threadId={id} onSaved={refresh} />
          )}
        </div>
      )}
    </section>
  );
}

function Messages({ t, onChanged, canSend }: { t: any; onChanged: () => void; canSend: boolean }) {
  const items = useMemo(() => {
    const m = t.messages.map((x: any) => ({ kind: "m", at: x.created_at, x }));
    const n = t.notes.map((x: any) => ({ kind: "n", at: x.at, x }));
    return [...m, ...n].sort((a, b) => a.at.localeCompare(b.at));
  }, [t]);
  const translate = useMutation({
    mutationFn: (id: string) =>
      app(`/comms/messages/${id}/translate`, { method: "POST", body: { target: "en" } }),
    onSuccess: onChanged,
    onError: toastError,
  });
  return (
    <ol
      className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4"
      aria-label="Messages"
      data-testid="messages"
    >
      {!items.length && (
        <li className="text-center text-sm text-muted-foreground">No messages yet.</li>
      )}
      {items.map((it: any) =>
        it.kind === "n" ? (
          <li
            key={`n-${it.x.id}`}
            className="mx-auto max-w-[85%] rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm"
          >
            <p className="mb-0.5 text-xs font-semibold text-warning-text">
              Internal note by {it.x.author ?? "someone"} · {when(it.x.at)}
            </p>
            <p className="whitespace-pre-wrap">{it.x.body}</p>
          </li>
        ) : (
          <li
            key={it.x.id}
            className={`flex ${it.x.direction === "out" ? "justify-end" : "justify-start"}`}
          >
            <div
              className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm ${it.x.direction === "out" ? "bg-accent" : "border bg-card"} ${it.x.status === "draft" ? "border-2 border-dashed border-warning" : ""}`}
            >
              {it.x.ai_drafted && it.x.status === "draft" && (
                <p className="mb-1 flex items-center gap-1 text-xs font-semibold text-warning-text">
                  <Bot className="size-3.5" aria-hidden="true" /> AI draft. Read it before you send
                  it.
                </p>
              )}
              {it.x.flagged && (
                <p className="mb-1 flex items-center gap-1 text-xs font-semibold text-pole-text">
                  <ShieldAlert className="size-3.5" aria-hidden="true" /> This message looks like it
                  gives orders. It is shown as plain text and nothing acts on it.
                </p>
              )}
              {it.x.subject && <p className="mb-1 font-semibold">{it.x.subject}</p>}
              <p className="whitespace-pre-wrap break-words">{it.x.body}</p>
              {it.x.translation && (
                <p className="mt-2 border-t pt-1 text-xs text-muted-foreground">
                  <Languages className="mr-1 inline size-3" aria-hidden="true" />
                  {it.x.translation.text}
                </p>
              )}
              <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>{when(it.x.created_at)}</span>
                {it.x.direction === "out" && (
                  <StatusBadge status={it.x.status} code={it.x.provider_code} />
                )}
                {it.x.direction === "out" && it.x.provider && <span>via {it.x.provider}</span>}
                {it.x.status === "cancelled" && it.x.cancelled_reason && (
                  <span>{CANCEL_TEXT[it.x.cancelled_reason] ?? it.x.cancelled_reason}</span>
                )}
                {it.x.error && it.x.status !== "sent" && (
                  <span className="text-pole-text">{it.x.error}</span>
                )}
                {it.x.direction === "in" && canSend && !it.x.translation && (
                  <button
                    className="font-semibold text-primary-text hover:underline"
                    onClick={() => translate.mutate(it.x.id)}
                  >
                    Translate to English
                  </button>
                )}
              </p>
            </div>
          </li>
        ),
      )}
    </ol>
  );
}

function NoteBox({ threadId, onSaved }: { threadId: string; onSaved: () => void }) {
  const [text, setText] = useState("");
  const m = useMutation({
    mutationFn: () =>
      app(`/comms/threads/${threadId}/notes`, { method: "POST", body: { body: text } }),
    onSuccess: () => {
      setText("");
      toast("Note saved. The candidate never sees it.");
      onSaved();
    },
    onError: toastError,
  });
  return (
    <div className="space-y-2">
      <label className="block text-sm">
        <span className="sr-only">Internal note</span>
        <textarea
          className={`${fieldCls} h-20 py-2`}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Only your team sees this"
        />
      </label>
      <Button size="sm" disabled={!text.trim() || m.isPending} onClick={() => m.mutate()}>
        Save note
      </Button>
    </div>
  );
}

function Composer({ t, blocked, onSent }: { t: any; blocked: boolean; onSent: () => void }) {
  const [text, setText] = useState("");
  const [subject, setSubject] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [lang, setLang] = useState("en");
  const [draftId, setDraftId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const templates = useQuery({
    queryKey: ["comms", "templates", t.channel, "approved"],
    queryFn: () =>
      app<{ templates: any[] }>(
        `/comms/templates${qs({ channel: t.channel, status: "approved" })}`,
      ),
  });
  const tpl = (templates.data?.templates ?? []).find((x) => x.id === templateId);
  const needsTemplate = t.channel === "whatsapp" && !t.window_open;
  const draft = useMutation({
    mutationFn: () =>
      app<any>(`/comms/threads/${t.id}/draft`, { method: "POST", body: { language: lang } }),
    onSuccess: (r) => {
      setText(r.draft.body);
      setSubject(r.draft.subject ?? "");
      setDraftId(r.draft.id);
      setTemplateId("");
      toast(
        `AI draft ready (${r.ai.mock ? "mock AI" : r.ai.model}). Read it, change it, then send it yourself.`,
      );
      onSent();
    },
    onError: toastError,
  });
  const send = useMutation({
    mutationFn: () =>
      draftId
        ? app(`/comms/drafts/${draftId}/send`, {
            method: "POST",
            body: { confirm: true, body: text, subject: subject || undefined },
          })
        : app(`/comms/threads/${t.id}/reply`, {
            method: "POST",
            body: tpl
              ? { template_id: tpl.id, confirm: true }
              : { body: text, subject: subject || undefined, confirm: true },
          }),
    onSuccess: () => {
      setText("");
      setSubject("");
      setDraftId(null);
      setTemplateId("");
      setConfirm(false);
      toast("Queued. You can follow its delivery in the conversation.");
      onSent();
    },
    onError: (e) => {
      setConfirm(false);
      toastError(e);
    },
  });
  const ready =
    !blocked &&
    (tpl || text.trim()) &&
    (t.channel !== "email" || tpl || subject.trim() || t.messages.length) &&
    t.candidate;
  return (
    <div className="space-y-2">
      {needsTemplate && (
        <p className="rounded-md bg-warning/15 px-3 py-2 text-xs text-warning-text">
          It has been more than 24 hours since this person wrote, so WhatsApp only allows an
          approved template.
        </p>
      )}
      {t.channel === "email" && !tpl && (
        <label className="block text-sm">
          <span className="sr-only">Subject</span>
          <input
            className={fieldCls}
            placeholder="Subject"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
          />
        </label>
      )}
      {tpl ? (
        <p className="rounded-md border bg-muted/40 px-3 py-2 text-sm whitespace-pre-wrap">
          {tpl.body}
        </p>
      ) : (
        <label className="block text-sm">
          <span className="sr-only">Message</span>
          <textarea
            className={`${fieldCls} h-24 py-2`}
            value={text}
            disabled={needsTemplate}
            onChange={(e) => setText(e.target.value)}
            placeholder={needsTemplate ? "Choose an approved template" : "Write a reply"}
          />
        </label>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Select
          aria-label="Template"
          className="h-9 w-48 text-xs"
          value={templateId}
          onChange={(e) => {
            setTemplateId(e.target.value);
            setDraftId(null);
          }}
        >
          <option value="">No template</option>
          {(templates.data?.templates ?? []).map((x) => (
            <option key={x.id} value={x.id}>
              {x.name} ({x.language})
            </option>
          ))}
        </Select>
        <Select
          aria-label="Draft language"
          className="h-9 w-32 text-xs"
          value={lang}
          onChange={(e) => setLang(e.target.value)}
        >
          {LANGUAGES.map(([c, n]) => (
            <option key={c} value={c}>
              {n}
            </option>
          ))}
        </Select>
        <Button
          size="sm"
          variant="outline"
          disabled={draft.isPending || blocked || !t.candidate}
          onClick={() => draft.mutate()}
        >
          <Bot /> Draft with AI
        </Button>
        <Button size="sm" className="ml-auto" disabled={!ready} onClick={() => setConfirm(true)}>
          <Send /> Send
        </Button>
      </div>
      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent>
          <DialogTitle>Send this message?</DialogTitle>
          <DialogDescription>
            To {t.candidate?.name ?? "this person"} on {CHANNEL_LABEL[t.channel]}. Opt-outs and
            consent are checked again when it goes out.
          </DialogDescription>
          <p className="mt-3 max-h-48 overflow-y-auto whitespace-pre-wrap rounded-md border bg-muted/40 p-3 text-sm">
            {tpl ? tpl.body : text}
          </p>
          {draftId && (
            <p className="mt-2 flex items-center gap-1 text-xs text-warning-text">
              <Bot className="size-3.5" aria-hidden="true" /> This started as an AI draft. By
              sending it you say you have read it.
            </p>
          )}
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirm(false)}>
              Not yet
            </Button>
            <Button disabled={send.isPending} onClick={() => send.mutate()}>
              <Check /> Yes, send it
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

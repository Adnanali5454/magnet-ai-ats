import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Send, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { toastError } from "@/components/ats/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { app } from "@/lib/app-api";
import { useAskContext, useAskSelection } from "@/lib/ask-context";
import type {
  AskConfigView,
  AskConversation,
  AskConversationSummary,
  AskMessage,
} from "@/lib/search-types";
import { cn } from "@/lib/utils";
import { AskChart } from "./AskChart";
import { ConfirmCard } from "./ConfirmCard";

const TOOL_NAMES: Record<string, string> = {
  analytics_stage_counts: "pipeline numbers",
  analytics_stuck_candidates: "waiting times",
  analytics_funnel: "job funnel",
  analytics_sources: "sources",
  rediscover_for_job: "past candidates",
  search_candidates: "search",
  jobs_list: "jobs",
  jobs_get: "job",
  jobs_pipeline: "job pipeline",
  candidates_get: "candidate",
  candidates_search: "candidates",
  applications_list: "applications",
  applications_bulk_move: "move candidates",
  applications_move: "move candidate",
};
const friendly = (n: string) => TOOL_NAMES[n] ?? n.replace(/_/g, " ");

export function useAskConversations() {
  return useQuery({
    queryKey: ["ask-conversations"],
    queryFn: () => app<AskConversationSummary[]>("/ask/conversations"),
  });
}

/** The chat itself, used in the side panel and on the Ask Magnet page. */
export function AskChat({
  conversationId,
  onConversation,
  className,
}: {
  conversationId: string | null;
  onConversation: (id: string | null) => void;
  className?: string;
}) {
  const qc = useQueryClient();
  const ctx = useAskContext();
  const selection = useAskSelection();
  const cfg = useQuery({
    queryKey: ["ask-config"],
    queryFn: () => app<AskConfigView>("/ask/config"),
    staleTime: 60_000,
  });
  const conv = useQuery({
    queryKey: ["ask-conv", conversationId],
    enabled: !!conversationId,
    queryFn: () => app<AskConversation>(`/ask/conversations/${conversationId}`),
  });
  const [text, setText] = useState("");
  const [optimistic, setOptimistic] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  const send = useMutation({
    mutationFn: (message: string) =>
      app<{ conversation_id: string; message: AskMessage }>("/ask/messages", {
        method: "POST",
        body: {
          conversation_id: conversationId ?? undefined,
          message,
          context: {
            kind: ctx.kind,
            id: ctx.id,
            path: ctx.path.slice(0, 200),
            selected_application_ids: selection.length ? selection.slice(0, 100) : undefined,
          },
        },
      }),
    onMutate: (m) => setOptimistic(m),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ["ask-conv", r.conversation_id] });
      await qc.invalidateQueries({ queryKey: ["ask-conversations"] });
      onConversation(r.conversation_id);
      setOptimistic(null);
    },
    onError: (e) => {
      setOptimistic(null);
      toastError(e);
    },
  });
  const messages = conv.data?.messages ?? [];
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages.length, optimistic, send.isPending]);

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const m = text.trim();
    if (!m || send.isPending) return;
    setText("");
    send.mutate(m);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  const suggestions =
    ctx.kind === "job"
      ? ["Show me the funnel", "Find past candidates for this job", "Show me stuck candidates"]
      : ctx.kind === "candidate"
        ? ["Tell me about this candidate"]
        : [
            "How many candidates are in Screening for each open job?",
            "Show me stuck candidates",
            "Where do our applications come from?",
          ];
  if (selection.length) suggestions.unshift(`Move these ${selection.length} to Phone screen`);

  if (cfg.data && !cfg.data.enabled)
    return (
      <div className={cn("p-6 text-sm", className)} role="note">
        Ask Magnet is switched off. A Magnet Admin can turn it on in Settings.
      </div>
    );

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col", className)}>
      <div
        className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4"
        aria-live="polite"
        aria-label="Conversation"
      >
        {messages.length === 0 && !optimistic && (
          <div className="text-sm">
            <div className="mb-3 flex items-center gap-2 font-semibold">
              <Sparkles className="size-4 text-primary-text" aria-hidden="true" /> Ask about your
              hiring
            </div>
            <p className="mb-3 text-muted-foreground">
              I answer from live Magnet data, only what you are allowed to see. To change anything I
              prepare a card and you press Confirm.
              {ctx.label ? ` I can see that you are looking at ${ctx.label}.` : ""}
            </p>
            <div className="flex flex-col items-start gap-2">
              {suggestions.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => send.mutate(s)}
                  className="rounded-xl border bg-card px-3 py-2 text-left hover:border-ring"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m, i) => (
          <Bubble
            key={m.id}
            m={m}
            onChanged={() => qc.invalidateQueries({ queryKey: ["ask-conv", conversationId] })}
            last={i === messages.length - 1}
          />
        ))}
        {optimistic && <UserBubble text={optimistic} />}
        {send.isPending && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Looking at your data...
          </p>
        )}
        <div ref={bottom} />
      </div>
      <form onSubmit={submit} className="border-t p-3">
        <div className="flex items-end gap-2">
          <textarea
            ref={box}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
            rows={2}
            maxLength={2000}
            placeholder={ctx.kind === "job" ? "Ask about this job..." : "Ask a question..."}
            aria-label="Your question for Ask Magnet"
            className="max-h-32 min-h-11 flex-1 resize-none rounded-xl border border-input bg-card px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <Button
            type="submit"
            size="icon"
            disabled={!text.trim() || send.isPending}
            aria-label="Send"
          >
            <Send />
          </Button>
        </div>
        <p className="mt-2 text-[0.7rem] text-muted-foreground">
          {cfg.data?.mock ? "Offline assistant (Mock AI), a fixed set of questions. " : ""}
          Chats are private to you and deleted after {cfg.data?.retention_days ?? 30} days. Enter
          sends, Shift Enter adds a line.
        </p>
      </form>
    </div>
  );
}

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-primary px-3.5 py-2 text-sm text-primary-foreground">
        {text}
      </p>
    </div>
  );
}

function Bubble({ m, onChanged, last }: { m: AskMessage; onChanged: () => void; last: boolean }) {
  if (m.role === "user") return <UserBubble text={m.text} />;
  const tools = [...new Set((m.meta.tools ?? []).filter((t) => t.ok).map((t) => friendly(t.name)))];
  return (
    <div className="flex">
      <div className="max-w-[92%] text-sm" data-testid="assistant-message">
        <p className="whitespace-pre-wrap rounded-2xl rounded-bl-md bg-muted px-3.5 py-2.5">
          {m.text}
        </p>
        {m.meta.refused && (
          <Badge variant="warning" className="mt-1.5">
            Not something I do
          </Badge>
        )}
        {m.meta.chart && <AskChart chart={m.meta.chart} />}
        {m.meta.card && <ConfirmCard card={m.meta.card} onDone={onChanged} />}
        {m.meta.notes?.map((n) => (
          <p key={n} className="mt-2 rounded-lg bg-warning/15 px-3 py-1.5 text-xs" role="note">
            {n}
          </p>
        ))}
        {tools.length > 0 && last && (
          <p className="mt-1.5 text-[0.7rem] text-muted-foreground">Based on: {tools.join(", ")}</p>
        )}
      </div>
    </div>
  );
}

export function HistoryList({
  activeId,
  onPick,
  onNew,
  className,
}: {
  activeId: string | null;
  onPick: (id: string) => void;
  onNew: () => void;
  className?: string;
}) {
  const qc = useQueryClient();
  const list = useAskConversations();
  const del = useMutation({
    mutationFn: (id: string) => app(`/ask/conversations/${id}`, { method: "DELETE" }),
    onSuccess: (_d, id) => {
      qc.invalidateQueries({ queryKey: ["ask-conversations"] });
      if (id === activeId) onNew();
    },
    onError: toastError,
  });
  const wipe = useMutation({
    mutationFn: () => app("/ask/conversations", { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["ask-conversations"] });
      onNew();
    },
    onError: toastError,
  });
  const rows = list.data ?? [];
  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      <div className="flex items-center justify-between gap-2 px-1 pb-2">
        <Button size="sm" onClick={onNew}>
          <Sparkles /> New chat
        </Button>
        {rows.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              window.confirm("Delete all of your Ask Magnet chats? This cannot be undone.") &&
              wipe.mutate()
            }
          >
            <Trash2 /> Delete all
          </Button>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="px-1 py-3 text-sm text-muted-foreground">
          No chats yet. Only you can see your chats; they are deleted after 30 days.
        </p>
      ) : (
        <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto">
          {rows.map((c) => (
            <li key={c.id} className="group flex items-center gap-1">
              <button
                type="button"
                onClick={() => onPick(c.id)}
                aria-current={c.id === activeId}
                className={cn(
                  "min-w-0 flex-1 rounded-lg px-3 py-2 text-left text-sm hover:bg-accent",
                  c.id === activeId && "bg-accent font-semibold",
                )}
              >
                <span className="block truncate">{c.title}</span>
                <span className="block text-xs font-normal text-muted-foreground">
                  {new Date(c.last_message_at).toLocaleString()}
                </span>
              </button>
              <button
                type="button"
                aria-label={`Delete chat ${c.title}`}
                onClick={() => del.mutate(c.id)}
                className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <Trash2 className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

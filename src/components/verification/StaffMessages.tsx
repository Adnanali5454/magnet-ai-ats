/* eslint-disable @typescript-eslint/no-explicit-any */
/** Candidate 360: the portal message thread with the candidate. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageSquare } from "lucide-react";
import { useState } from "react";
import { fieldCls, when } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { Button } from "@/components/ui/button";
import { app } from "@/lib/app-api";

export function StaffMessages({
  applicationId,
  canSend,
}: {
  applicationId: string;
  canSend: boolean;
}) {
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const q = useQuery({
    queryKey: ["portal-messages", applicationId],
    queryFn: () => app<{ messages: any[] }>(`/applications/${applicationId}/messages`),
  });
  const send = useMutation({
    mutationFn: () =>
      app<any>(`/applications/${applicationId}/messages`, { method: "POST", body: { body: text } }),
    onSuccess: () => {
      setText("");
      toast("Message sent");
      void qc.invalidateQueries({ queryKey: ["portal-messages", applicationId] });
    },
    onError: toastError,
  });
  if (q.isError) return null;
  const rows = q.data?.messages ?? [];
  return (
    <section className="surface-card space-y-3 p-5" aria-label="Messages with the candidate">
      <h2 className="flex items-center gap-2 text-base">
        <MessageSquare className="size-4 text-primary-text" aria-hidden="true" /> Candidate portal
        messages
      </h2>
      {rows.length === 0 && <p className="text-sm text-muted-foreground">No messages yet.</p>}
      <ul className="space-y-2 text-sm">
        {rows.map((m) => (
          <li
            key={m.id}
            className={
              m.direction === "from_candidate"
                ? "rounded-lg bg-accent/50 p-2"
                : "rounded-lg bg-muted/50 p-2"
            }
          >
            <span className="text-xs text-muted-foreground">
              {m.author} · {when(m.at)}
            </span>
            <p className="whitespace-pre-wrap">{m.body}</p>
          </li>
        ))}
      </ul>
      {canSend && (
        <div className="space-y-2">
          <textarea
            aria-label="Message"
            className={`${fieldCls} h-20 py-2`}
            placeholder="Write to the candidate. No pay or private details."
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <Button size="sm" disabled={!text.trim() || send.isPending} onClick={() => send.mutate()}>
            Send
          </Button>
        </div>
      )}
    </section>
  );
}

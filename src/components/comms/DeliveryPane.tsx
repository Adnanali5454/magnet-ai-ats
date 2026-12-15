/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";
import { useState } from "react";
import { Select, when } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { app, qs } from "@/lib/app-api";
import { CANCEL_TEXT, CHANNEL_LABEL, STATUS_TEXT } from "@/lib/comms";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { ChannelIcon, StatusBadge } from "./shared";

export function DeliveryPane() {
  const { data: session } = useSession();
  const canManage = can(session?.user.roles ?? [], "comms.manage");
  const qc = useQueryClient();
  const [status, setStatus] = useState("dead");
  const stats = useQuery({
    queryKey: ["comms", "overview"],
    queryFn: () => app<any>("/comms/overview"),
    refetchInterval: 20_000,
  });
  const problems = useQuery({
    queryKey: ["comms", "problems", status],
    queryFn: () => app<{ messages: any[] }>(`/comms/problems${qs({ status })}`),
  });
  const sup = useQuery({
    queryKey: ["comms", "suppressions"],
    queryFn: () => app<{ suppressions: any[] }>("/comms/suppressions"),
  });
  const retry = useMutation({
    mutationFn: (id: string) => app(`/comms/messages/${id}/retry`, { method: "POST", body: {} }),
    onSuccess: () => {
      toast("Back on the queue");
      void qc.invalidateQueries({ queryKey: ["comms"] });
    },
    onError: toastError,
  });
  const s = stats.data;
  return (
    <div className="space-y-8">
      <section aria-labelledby="d-stats">
        <h2 id="d-stats" className="mb-3 text-eyebrow">
          Last 24 hours
        </h2>
        {stats.isPending ? (
          <Skeleton className="h-24" />
        ) : stats.isError ? (
          <p role="alert" className="text-sm text-pole-text">
            {(stats.error as Error).message}
          </p>
        ) : (
          <>
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7">
              {["queued", "sent", "delivered", "read", "failed", "dead", "cancelled"].map((k) => (
                <li key={k} className="surface-card p-3">
                  <p className="text-2xl font-semibold" data-testid={`stat-${k}`}>
                    {s.by_status[k] ?? 0}
                  </p>
                  <p className="text-xs text-muted-foreground">{STATUS_TEXT[k]}</p>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-muted-foreground">
              {s.queue.queued ?? 0} waiting, {s.queue.sending ?? 0} sending now. Oldest waiting for{" "}
              {s.oldest_due_seconds} s. {s.delivery_events} delivery reports recorded.
            </p>
            {Object.keys(s.by_provider).length > 0 && (
              <table className="mt-3 w-full text-sm">
                <caption className="sr-only">Messages by provider</caption>
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="py-1">Provider</th>
                    <th>Sent</th>
                    <th>Delivered</th>
                    <th>Read</th>
                    <th>Failed</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(s.by_provider).map(([p, m]: [string, any]) => (
                    <tr key={p} className="border-t">
                      <td className="py-1 font-semibold">{p}</td>
                      <td>{m.sent ?? 0}</td>
                      <td>{m.delivered ?? 0}</td>
                      <td>{m.read ?? 0}</td>
                      <td>{(m.failed ?? 0) + (m.dead ?? 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}
      </section>
      <section aria-labelledby="d-problems">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 id="d-problems" className="text-eyebrow">
            Problems
          </h2>
          <Select
            aria-label="Show"
            className="w-40"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="dead">Gave up (dead letter)</option>
            <option value="failed">Failed</option>
            <option value="queued">Waiting</option>
            <option value="cancelled">Cancelled</option>
          </Select>
        </div>
        {problems.isPending ? (
          <Skeleton className="h-20" />
        ) : !problems.data?.messages.length ? (
          <p className="surface-card p-4 text-sm text-muted-foreground">Nothing here.</p>
        ) : (
          <ul className="space-y-2">
            {problems.data.messages.map((m: any) => (
              <li key={m.id} className="surface-card p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <ChannelIcon channel={m.channel} />
                  <span className="font-semibold">{CHANNEL_LABEL[m.channel]}</span>
                  <StatusBadge status={m.status} code={m.provider_code} />
                  {m.provider && (
                    <span className="text-xs text-muted-foreground">via {m.provider}</span>
                  )}
                  <span className="text-xs text-muted-foreground">
                    {m.attempts} tries · {when(m.updated_at)}
                  </span>
                  {m.cancelled_reason && (
                    <span className="text-xs">
                      {CANCEL_TEXT[m.cancelled_reason] ?? m.cancelled_reason}
                    </span>
                  )}
                  {canManage && ["dead", "failed"].includes(m.status) && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="ml-auto"
                      disabled={retry.isPending}
                      onClick={() => retry.mutate(m.id)}
                    >
                      <RotateCcw /> Try again
                    </Button>
                  )}
                </div>
                {m.error && <p className="mt-1 text-xs text-pole-text">{m.error}</p>}
                {m.events.length > 0 && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {m.events
                      .map(
                        (e: any) =>
                          `${STATUS_TEXT[e.status] ?? e.status}${e.code ? ` (${e.code})` : ""}`,
                      )
                      .join(" → ")}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="d-supp">
        <h2 id="d-supp" className="mb-3 text-eyebrow">
          Opted out
        </h2>
        <p className="mb-2 text-sm text-muted-foreground">
          Nothing is sent to these people or numbers. A STOP in English, Hindi or Hinglish on any
          channel puts someone here for every channel. Open a conversation to see a person's full
          consent record.
        </p>
        {sup.isPending ? (
          <Skeleton className="h-16" />
        ) : !sup.data?.suppressions.length ? (
          <p className="surface-card p-4 text-sm text-muted-foreground">Nobody has opted out.</p>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {sup.data.suppressions.slice(0, 50).map((x: any) => (
              <li
                key={x.id}
                className="surface-card flex items-center justify-between gap-2 p-3 text-sm"
              >
                <span>
                  {x.by_address && !x.candidate_id ? "A number or address" : "A candidate"}
                </span>
                <span className="flex items-center gap-2">
                  <Badge variant="muted">
                    {x.channel === "all" ? "All channels" : CHANNEL_LABEL[x.channel]}
                  </Badge>
                  <span className="text-xs text-muted-foreground">{when(x.since)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast, toastError } from "@/components/ats/toast";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { app } from "@/lib/app-api";
import { StatusChip, ago, type Any, type EventRow } from "./shared";

export default function Queue({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const failed = useQuery({
    queryKey: ["capture", "failed"],
    queryFn: () => app<{ events: EventRow[] }>("/capture/error-queue"),
  });
  const dead = useQuery({
    queryKey: ["capture", "dead"],
    queryFn: () => app<{ events: EventRow[] }>("/capture/dead-letters"),
  });
  const retry = useMutation({
    mutationFn: (id: string) =>
      app<Any>(`/capture/events/${id}/retry`, { method: "POST", body: {} }),
    onSuccess: (r) => {
      toast(r.claimed ? `Tried again: ${r.status}` : "Someone else is already on it");
      void qc.invalidateQueries({ queryKey: ["capture"] });
    },
    onError: toastError,
  });
  const all = useMutation({
    mutationFn: () => app<Any>("/capture/replay/failed", { method: "POST", body: {} }),
    onSuccess: (r) => {
      toast(`Retried ${r.retried}: ${r.done} saved, ${r.still_failing} still failing`);
      void qc.invalidateQueries({ queryKey: ["capture"] });
    },
    onError: toastError,
  });
  const Table = ({
    rows,
    title,
    empty,
  }: {
    rows: EventRow[] | undefined;
    title: string;
    empty: string;
  }) => (
    <section aria-label={title} className="mb-6">
      <h2 className="mb-2 text-eyebrow">{title}</h2>
      {!rows ? (
        <Skeleton className="h-24 w-full" />
      ) : rows.length === 0 ? (
        <p className="surface-card p-4 text-sm text-muted-foreground">{empty}</p>
      ) : (
        <div className="surface-card overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th className="p-3">Channel</th>
                <th className="p-3">Received</th>
                <th className="p-3">Status</th>
                <th className="p-3">Tries</th>
                <th className="p-3">What went wrong</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id} className="border-t border-border align-top">
                  <td className="p-3">{e.channel}</td>
                  <td className="p-3">{ago(e.received_at)}</td>
                  <td className="p-3">
                    <StatusChip status={e.status} />
                  </td>
                  <td className="p-3">{e.attempts}</td>
                  <td className="p-3 max-w-md">
                    {e.last_error ?? ""}
                    {e.next_attempt_at && e.status === "failed"
                      ? ` Next try ${ago(e.next_attempt_at).replace("ago", "")}`.replace(
                          "never",
                          "soon",
                        )
                      : ""}
                  </td>
                  <td className="p-3 text-right">
                    {canManage && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={retry.isPending}
                        onClick={() => retry.mutate(e.id)}
                      >
                        Try again
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
  return (
    <div>
      {canManage && (
        <div className="mb-4 flex justify-end">
          <Button variant="outline" disabled={all.isPending} onClick={() => all.mutate()}>
            Retry everything that failed
          </Button>
        </div>
      )}
      <Table title="Retrying" rows={failed.data?.events} empty="Nothing is waiting for a retry." />
      <Table
        title="Dead letters: a person needs to look"
        rows={dead.data?.events}
        empty="Nothing is stuck. No lead has been lost."
      />
    </div>
  );
}

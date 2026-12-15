import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast, toastError } from "@/components/ats/toast";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { app } from "@/lib/app-api";
import { ago, type Any } from "./shared";

export default function Drafts({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["capture", "drafts"],
    queryFn: () => app<{ drafts: Any[] }>("/capture/drafts"),
  });
  const decide = useMutation({
    mutationFn: (v: { id: string; decision: "approve" | "discard" }) =>
      app<Any>(`/capture/drafts/${v.id}/decide`, {
        method: "POST",
        body: { decision: v.decision },
      }),
    onSuccess: (r) => {
      toast(
        r.status === "sent"
          ? "Sent"
          : r.status === "approved"
            ? "Approved. No message provider is switched on, so nothing was sent yet."
            : "Discarded",
      );
      void qc.invalidateQueries({ queryKey: ["capture"] });
    },
    onError: toastError,
  });
  if (q.isPending) return <Skeleton className="h-32 w-full" />;
  const rows = q.data?.drafts ?? [];
  return (
    <div>
      <p className="mb-3 text-sm text-muted-foreground">
        Magnet never writes to a candidate on its own. These are the replies it drafted; nothing
        goes out until you approve it.
      </p>
      {rows.length === 0 ? (
        <p className="surface-card p-4 text-sm text-muted-foreground">No drafts are waiting.</p>
      ) : (
        <ul className="space-y-3">
          {rows.map((d) => (
            <li key={d.id} className="surface-card p-4 text-sm">
              <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold">
                  {d.channel === "whatsapp" ? "WhatsApp" : "Email"} to {d.to}
                </span>
                <span className="text-xs text-muted-foreground">{ago(d.created_at)}</span>
              </div>
              {d.subject && (
                <div className="text-xs text-muted-foreground">Subject: {d.subject}</div>
              )}
              <p className="my-2 whitespace-pre-wrap rounded-lg bg-muted p-3">{d.body}</p>
              {canManage && (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    disabled={decide.isPending}
                    onClick={() => decide.mutate({ id: d.id, decision: "approve" })}
                  >
                    Approve and send
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={decide.isPending}
                    onClick={() => decide.mutate({ id: d.id, decision: "discard" })}
                  >
                    Discard
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

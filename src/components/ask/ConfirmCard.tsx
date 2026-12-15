import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Check, TriangleAlert, X } from "lucide-react";
import { toast, toastError } from "@/components/ats/toast";
import { Button } from "@/components/ui/button";
import { app } from "@/lib/app-api";
import type { AskCardData } from "@/lib/search-types";
import { cn } from "@/lib/utils";

/** The only way Ask Magnet changes anything: this card says exactly what will happen, and nothing runs until a person presses Confirm. */
export function ConfirmCard({ card, onDone }: { card: AskCardData; onDone: () => void }) {
  const qc = useQueryClient();
  const confirm = useMutation({
    mutationFn: () =>
      app<{ status: string; summary: string }>(`/ask/actions/${card.pending_id}/confirm`, {
        method: "POST",
        body: {},
      }),
    onSuccess: (r) => {
      toast(r.summary);
      qc.invalidateQueries({ queryKey: ["pipeline"] });
      qc.invalidateQueries({ queryKey: ["jobs"] });
      qc.invalidateQueries({ queryKey: ["candidates"] });
      onDone();
    },
    onError: (e) => {
      toastError(e);
      onDone();
    },
  });
  const cancel = useMutation({
    mutationFn: () => app(`/ask/actions/${card.pending_id}/cancel`, { method: "POST", body: {} }),
    onSuccess: onDone,
    onError: toastError,
  });
  const pending = card.status === "pending";
  const okCount = card.items.filter((i) => i.ok).length;
  return (
    <section
      className={cn(
        "mt-3 rounded-xl border-2 bg-card p-3",
        pending ? "border-primary/60" : "border-border opacity-90",
      )}
      aria-label="Change waiting for your confirmation"
      data-testid="confirm-card"
    >
      <h3 className="text-sm font-bold">{card.title}</h3>
      <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-sm">
        {card.items.map((it, i) => (
          <li
            key={i}
            className={cn(
              "flex flex-wrap items-center gap-x-1.5",
              !it.ok && "text-muted-foreground",
            )}
          >
            {it.ok ? (
              <Check className="size-3.5 shrink-0 text-success-text" aria-hidden="true" />
            ) : (
              <TriangleAlert className="size-3.5 shrink-0 text-warning-text" aria-hidden="true" />
            )}
            <span className="font-semibold">{it.label}</span>
            {it.from && it.to && (
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                {it.from} <ArrowRight className="size-3" aria-hidden="true" /> {it.to}
              </span>
            )}
            {it.note && <span className="w-full pl-5 text-xs">{it.note}</span>}
          </li>
        ))}
      </ul>
      <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
        {card.effects.map((e) => (
          <li key={e}>{e}</li>
        ))}
      </ul>
      {pending ? (
        <div className="mt-3 flex gap-2">
          <Button
            size="sm"
            onClick={() => confirm.mutate()}
            disabled={confirm.isPending || cancel.isPending || okCount === 0}
          >
            <Check /> Confirm
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => cancel.mutate()}
            disabled={confirm.isPending || cancel.isPending}
          >
            <X /> Cancel
          </Button>
        </div>
      ) : (
        <p className="mt-2 text-xs font-semibold" role="status">
          {card.status === "executed"
            ? (card.result ?? "Done.")
            : card.status === "cancelled"
              ? "Cancelled. Nothing changed."
              : card.status === "expired"
                ? "This card expired. Ask again to prepare it."
                : (card.result ?? "That did not work.")}
        </p>
      )}
    </section>
  );
}

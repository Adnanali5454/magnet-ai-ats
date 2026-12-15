import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { PageHeader } from "@/components/shell/PageHeader";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { app } from "@/lib/app-api";
import { RECOMMENDATION_LABELS } from "@/lib/interviews";
import type { Debrief } from "@/lib/interviews-types";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";

export const Route = createFileRoute("/_app/interviews_/debrief/$applicationId")({
  component: DebriefPage,
});

function DebriefPage() {
  const { applicationId } = Route.useParams();
  const qc = useQueryClient();
  const { data: session } = useSession();
  const canNote = can(session?.user.roles ?? [], "pipeline.move");
  const d = useQuery({
    queryKey: ["debrief", applicationId],
    queryFn: () => app<Debrief>(`/applications/${applicationId}/debrief`),
  });
  const [decision, setDecision] = useState<"hire" | "no_hire" | "undecided">("undecided");
  const [note, setNote] = useState("");
  const save = useMutation({
    mutationFn: () =>
      app(`/applications/${applicationId}/debrief-notes`, {
        method: "POST",
        body: { decision, note },
      }),
    onSuccess: () => {
      toast("Decision note saved");
      setNote("");
      qc.invalidateQueries({ queryKey: ["debrief", applicationId] });
    },
    onError: toastError,
  });
  const x = d.data;
  return (
    <>
      <PageHeader
        title="Debrief"
        description="Every submitted scorecard side by side. The decision is always written by a person."
        crumbs={[
          { label: "Home", to: "/" },
          { label: "Interviews", to: "/interviews" },
          { label: "Debrief" },
        ]}
      />
      {!x ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="space-y-6" data-testid="debrief">
          {x.blind && <p className="rounded-lg bg-secondary p-3 text-sm">{x.message}</p>}
          <section className="surface-card p-4">
            <h2 className="mb-2 font-display text-base font-semibold">Recommendations</h2>
            <p className="flex flex-wrap gap-3 text-sm">
              {(["strong_yes", "yes", "no", "strong_no"] as const).map((r) => (
                <span key={r}>
                  {RECOMMENDATION_LABELS[r]}: <strong>{x.recommendations.tally[r] ?? 0}</strong>
                </span>
              ))}
            </p>
            {x.recommendations.disagreement && (
              <p className="mt-2 text-sm font-semibold text-warning-text">
                The panel does not agree. Talk it through before deciding.
              </p>
            )}
          </section>
          <section className="surface-card overflow-x-auto p-4">
            <h2 className="mb-2 font-display text-base font-semibold">Scores by criterion</h2>
            {x.matrix.length === 0 ? (
              <p className="text-sm text-muted-foreground">No submitted scorecards yet.</p>
            ) : (
              <table className="w-full min-w-[32rem] text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="py-1 pr-3">Criterion</th>
                    {x.scorecards.map((s) => (
                      <th key={s.id} className="py-1 pr-3">
                        {s.name}
                      </th>
                    ))}
                    <th className="py-1">Mean</th>
                  </tr>
                </thead>
                <tbody>
                  {x.matrix.map((m) => (
                    <tr key={m.key} className="border-t align-top">
                      <td className="py-2 pr-3 font-semibold">
                        {m.label}{" "}
                        {m.disagreement && (
                          <span className="text-xs text-warning-text">(spread {m.spread})</span>
                        )}
                      </td>
                      {x.scorecards.map((s) => {
                        const c = m.cells.find((cell) => cell.scorecard_id === s.id);
                        return (
                          <td key={s.id} className="py-2 pr-3">
                            {c ? c.score : "-"}
                            {c?.evidence && (
                              <p className="max-w-56 text-xs text-muted-foreground">{c.evidence}</p>
                            )}
                          </td>
                        );
                      })}
                      <td className="py-2">{m.mean?.toFixed(1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <section className="surface-card space-y-3 p-4">
            <h2 className="font-display text-base font-semibold">Decision notes</h2>
            {x.notes.map((n) => (
              <p key={n.id} className="text-sm">
                <strong>{n.author}</strong> ({n.decision.replace("_", " ")}): {n.note}
              </p>
            ))}
            {canNote && (
              <div className="space-y-2">
                <div className="flex gap-2 text-sm">
                  {(["hire", "no_hire", "undecided"] as const).map((v) => (
                    <label key={v} className="flex items-center gap-1">
                      <input
                        type="radio"
                        name="dec"
                        checked={decision === v}
                        onChange={() => setDecision(v)}
                      />{" "}
                      {v === "no_hire" ? "No hire" : v === "hire" ? "Hire" : "Undecided"}
                    </label>
                  ))}
                </div>
                <textarea
                  aria-label="Decision note"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  className="min-h-20 w-full rounded-lg border border-input bg-card p-2 text-sm"
                  placeholder="Why? (a person writes this)"
                />
                <Button
                  disabled={note.trim().length < 5 || save.isPending}
                  onClick={() => save.mutate()}
                >
                  Save decision note
                </Button>
              </div>
            )}
          </section>
        </div>
      )}
    </>
  );
}

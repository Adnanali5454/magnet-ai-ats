import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { app } from "@/lib/app-api";
import type { JobDetail } from "@/lib/ats-types";
import { toast, toastError } from "../toast";

interface StageRow {
  id?: string;
  name: string;
  kind: "applied" | "active" | "offer" | "hired";
  slaHours: number | null;
  requiresScorecard: boolean;
  count: number;
}
interface Criterion {
  key: string;
  label: string;
  weight: number;
}

const toRows = (job: JobDetail): StageRow[] =>
  job.stages.map((s) => ({
    id: s.id,
    name: s.name,
    kind: s.kind as StageRow["kind"],
    slaHours: s.sla_hours,
    requiresScorecard: s.requires_scorecard,
    count: s.active_count,
  }));

export function StagesTab({ job, canEdit }: { job: JobDetail; canEdit: boolean }) {
  const qc = useQueryClient();
  const [rows, setRows] = useState<StageRow[]>(() => toRows(job));
  const [cards, setCards] = useState<Record<string, Criterion[]>>({});
  useEffect(() => {
    setRows(toRows(job));
    setCards(
      Object.fromEntries(
        job.scorecards
          .filter((c) => c.stage_id)
          .map((c) => [c.stage_id!, c.criteria as Criterion[]]),
      ),
    );
  }, [job]);
  const patch = (i: number, p: Partial<StageRow>) =>
    setRows((r) => r.map((x, n) => (n === i ? { ...x, ...p } : x)));
  const swap = (i: number, j: number) =>
    setRows((r) => {
      const n = [...r];
      [n[i], n[j]] = [n[j], n[i]];
      return n;
    });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["job", job.id] });
    qc.invalidateQueries({ queryKey: ["pipeline", job.id] });
  };

  const save = useMutation({
    mutationFn: async () => {
      await app("/jobs/" + job.id + "/stages", {
        method: "PUT",
        body: {
          stages: rows.map((r) => ({
            id: r.id,
            name: r.name,
            kind: r.kind,
            slaHours: r.slaHours,
            requiresScorecard: r.requiresScorecard,
          })),
        },
      });
      for (const r of rows)
        if (r.id && r.requiresScorecard && cards[r.id])
          await app(`/jobs/${job.id}/stages/${r.id}/scorecard`, {
            method: "PUT",
            body: { criteria: cards[r.id] },
          });
    },
    onSuccess: () => {
      toast("Stages saved");
      refresh();
    },
    onError: toastError,
  });
  const dirty =
    JSON.stringify(rows) !== JSON.stringify(toRows(job)) ||
    JSON.stringify(cards) !==
      JSON.stringify(
        Object.fromEntries(
          job.scorecards.filter((c) => c.stage_id).map((c) => [c.stage_id!, c.criteria]),
        ),
      );

  return (
    <section className="surface-card p-5">
      <h2 className="text-lg">Hiring steps</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Each step can have a time limit (Magnet creates a task when someone waits too long) and a
        scorecard that must be filled before a candidate moves on.
      </p>
      <ol className="mt-4 space-y-3">
        {rows.map((r, i) => {
          const fixed = i === 0 || i === rows.length - 1;
          return (
            <li key={r.id ?? `new-${i}`} className="rounded-xl border border-border p-3">
              <div className="flex flex-wrap items-center gap-3">
                <span className="grid size-7 place-items-center rounded-full bg-muted text-xs font-bold">
                  {i + 1}
                </span>
                <Input
                  value={r.name}
                  onChange={(e) => patch(i, { name: e.target.value })}
                  disabled={!canEdit}
                  className="h-9 w-48"
                  aria-label={`Step ${i + 1} name`}
                />
                <label className="flex items-center gap-2 text-sm">
                  Time limit (hours)
                  <Input
                    type="number"
                    min={1}
                    value={r.slaHours ?? ""}
                    onChange={(e) =>
                      patch(i, { slaHours: e.target.value ? Number(e.target.value) : null })
                    }
                    disabled={!canEdit}
                    className="h-9 w-24"
                  />
                </label>
                {!fixed && (
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={r.requiresScorecard}
                      onChange={(e) => patch(i, { requiresScorecard: e.target.checked })}
                      disabled={!canEdit}
                      className="size-4 accent-[var(--primary)]"
                    />{" "}
                    Scorecard needed
                  </label>
                )}
                {r.count > 0 && <Badge variant="muted">{r.count} here</Badge>}
                {canEdit && !fixed && (
                  <span className="ml-auto flex gap-1">
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-8"
                      disabled={i <= 1}
                      onClick={() => swap(i, i - 1)}
                      aria-label="Move up"
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-8"
                      disabled={i >= rows.length - 2}
                      onClick={() => swap(i, i + 1)}
                      aria-label="Move down"
                    >
                      <ArrowDown />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-8"
                      disabled={r.count > 0}
                      onClick={() => setRows((x) => x.filter((_, n) => n !== i))}
                      aria-label="Remove step"
                    >
                      <Trash2 />
                    </Button>
                  </span>
                )}
              </div>
              {r.requiresScorecard && r.id && (
                <div className="mt-3 rounded-lg bg-muted/60 p-3">
                  <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
                    Scorecard
                  </p>
                  <ul className="mt-2 space-y-2">
                    {(cards[r.id] ?? []).map((c, n) => (
                      <li key={c.key + n} className="flex flex-wrap items-center gap-2">
                        <Input
                          value={c.label}
                          disabled={!canEdit}
                          className="h-8 w-64"
                          aria-label="Criterion"
                          onChange={(e) =>
                            setCards((s) => ({
                              ...s,
                              [r.id!]: s[r.id!].map((x, k) =>
                                k === n ? { ...x, label: e.target.value } : x,
                              ),
                            }))
                          }
                        />
                        <label className="flex items-center gap-1 text-xs">
                          Weight{" "}
                          <Input
                            type="number"
                            min={0}
                            max={10}
                            value={c.weight}
                            disabled={!canEdit}
                            className="h-8 w-16"
                            onChange={(e) =>
                              setCards((s) => ({
                                ...s,
                                [r.id!]: s[r.id!].map((x, k) =>
                                  k === n ? { ...x, weight: Number(e.target.value) } : x,
                                ),
                              }))
                            }
                          />
                        </label>
                        {canEdit && (
                          <Button
                            size="icon"
                            variant="ghost"
                            className="size-7"
                            aria-label="Remove criterion"
                            onClick={() =>
                              setCards((s) => ({
                                ...s,
                                [r.id!]: s[r.id!].filter((_, k) => k !== n),
                              }))
                            }
                          >
                            <Trash2 />
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                  {canEdit && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="mt-2"
                      onClick={() =>
                        setCards((s) => ({
                          ...s,
                          [r.id!]: [
                            ...(s[r.id!] ?? []),
                            { key: `c${Date.now()}`, label: "New criterion", weight: 1 },
                          ],
                        }))
                      }
                    >
                      <Plus /> Add criterion
                    </Button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {canEdit && (
        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            variant="outline"
            onClick={() =>
              setRows((r) => [
                ...r.slice(0, -1),
                {
                  name: "New step",
                  kind: "active" as const,
                  slaHours: 72,
                  requiresScorecard: false,
                  count: 0,
                },
                r[r.length - 1],
              ])
            }
          >
            <Plus /> Add a step
          </Button>
          <Button onClick={() => save.mutate()} disabled={!dirty || save.isPending}>
            {save.isPending ? "Saving..." : "Save steps"}
          </Button>
        </div>
      )}
    </section>
  );
}

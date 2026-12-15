import { useCallback, useEffect, useMemo, useState } from "react";
import { Columns3, Plus, Rows3, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { setAskSelection } from "@/lib/ask-context";
import { labelOf } from "@/lib/ats";
import { cn } from "@/lib/utils";
import { AddCandidateDialog } from "../AddCandidateDialog";
import { Select } from "../ui";
import { Board } from "./Board";
import { ConfirmHireDialog } from "./HireDialogs";
import { RejectDialog } from "./RejectDialog";
import { Table } from "./Table";
import { useMoveCards, usePipeline, useRejectCards } from "./usePipeline";

export function PipelineTab({
  jobId,
  canMove,
  canAdd,
}: {
  jobId: string;
  canMove: boolean;
  canAdd: boolean;
}) {
  const [view, setView] = useState<"board" | "table">("board");
  const [showAll, setShowAll] = useState(false);
  const status = view === "table" && showAll ? "all" : "active";
  const q = usePipeline(jobId, status);
  const move = useMoveCards(jobId, status);
  const reject = useRejectCards(jobId);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [focusedId, setFocusedId] = useState<string | null>(null);
  // Ask Magnet reads this: "move these 3" means the cards ticked here
  useEffect(() => {
    setAskSelection([...selected]);
    return () => setAskSelection([]);
  }, [selected]);
  const [rejecting, setRejecting] = useState<string[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [hiring, setHiring] = useState<{ ids: string[]; stageId: string } | null>(null);
  const p = q.data;

  const toggle = useCallback(
    (id: string) =>
      setSelected((s) => {
        const n = new Set(s);
        if (!n.delete(id)) n.add(id);
        return n;
      }),
    [],
  );
  const toggleAll = useCallback(
    (ids: string[], on: boolean) =>
      setSelected((s) => {
        const n = new Set(s);
        for (const i of ids) {
          if (on) n.add(i);
          else n.delete(i);
        }
        return n;
      }),
    [],
  );

  const order = useMemo(() => {
    if (!p) return [] as { id: string; stageIdx: number }[];
    const idx = new Map(p.stages.map((s, i) => [s.id, i]));
    return p.cards
      .filter((c) => c.stage_id)
      .map((c) => ({ id: c.id, stageIdx: idx.get(c.stage_id!) ?? 0 }));
  }, [p]);

  const moveIds = (ids: string[], stageId: string) => {
    if (!canMove) return;
    if (p?.stages.find((s) => s.id === stageId)?.kind === "hired") {
      setHiring({ ids, stageId });
      return;
    }
    move.mutate({ ids, stageId });
    setSelected(new Set());
  };

  // Keyboard: J and K move through the column, H and L change column, E advances, R rejects, X selects, Enter opens.
  useEffect(() => {
    if (!p || view !== "board") return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (
        t.closest("input, textarea, select, [contenteditable], [role=dialog]") ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      )
        return;
      const k = e.key.toLowerCase();
      const cur = p.cards.find((c) => c.id === focusedId);
      const colCards = (stageId: string | null) => p.cards.filter((c) => c.stage_id === stageId);
      if (k === "j" || k === "k") {
        e.preventDefault();
        const list = cur
          ? colCards(cur.stage_id)
          : colCards(p.stages.find((s) => colCards(s.id).length)?.id ?? null);
        if (!list.length) return;
        const i = cur ? list.findIndex((c) => c.id === cur.id) : -1;
        const n = k === "j" ? Math.min(list.length - 1, i + 1) : Math.max(0, i - 1);
        setFocusedId(list[n].id);
      } else if ((k === "h" || k === "l") && cur) {
        e.preventDefault();
        const si = p.stages.findIndex((s) => s.id === cur.stage_id);
        for (
          let n = si + (k === "l" ? 1 : -1);
          n >= 0 && n < p.stages.length;
          n += k === "l" ? 1 : -1
        ) {
          const list = colCards(p.stages[n].id);
          if (list.length) {
            setFocusedId(list[0].id);
            break;
          }
        }
      } else if (k === "x" && cur) {
        e.preventDefault();
        toggle(cur.id);
      } else if (k === "e" && canMove) {
        const ids = selected.size ? [...selected] : cur ? [cur.id] : [];
        if (!ids.length) return;
        e.preventDefault();
        const first = p.cards.find((c) => c.id === ids[0]);
        const si = p.stages.findIndex((s) => s.id === first?.stage_id);
        const next = p.stages[si + 1];
        if (next) {
          move.mutate({ ids, stageId: next.id });
          setSelected(new Set());
        }
      } else if (k === "r" && canMove) {
        const ids = selected.size ? [...selected] : cur ? [cur.id] : [];
        if (ids.length) {
          e.preventDefault();
          setRejecting(ids);
        }
      } else if (k === "enter" && cur) {
        window.location.assign(`/candidates/${cur.candidate_id}`);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [p, view, focusedId, selected, canMove, move, toggle]);

  if (q.isPending)
    return (
      <div className="flex gap-3">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-96 w-72" />
        ))}
      </div>
    );
  if (q.isError)
    return (
      <p className="surface-card p-6 text-sm" role="alert">
        We could not load the pipeline. {(q.error as Error).message}
      </p>
    );
  const total = p!.cards.length;
  const rejectName =
    rejecting?.length === 1 ? p!.cards.find((c) => c.id === rejecting[0])?.full_name : undefined;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div role="group" aria-label="View" className="flex rounded-xl bg-muted p-1">
          {(
            [
              ["board", "Board", Columns3],
              ["table", "Table", Rows3],
            ] as const
          ).map(([k, label, Icon]) => (
            <button
              key={k}
              aria-pressed={view === k}
              onClick={() => setView(k)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-semibold",
                view === k ? "bg-card shadow-sm" : "text-muted-foreground",
              )}
            >
              <Icon className="size-4" /> {label}
            </button>
          ))}
        </div>
        {view === "table" && (
          <label className="inline-flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={showAll}
              onChange={(e) => setShowAll(e.target.checked)}
              className="size-4 accent-[var(--primary)]"
            />{" "}
            Include rejected and hired
          </label>
        )}
        <span className="text-sm text-muted-foreground" data-testid="card-count">
          {total} {total === 1 ? "candidate" : "candidates"}
          {p!.truncated ? " (first 5,000)" : ""}
        </span>
        <div className="ml-auto flex items-center gap-3">
          {view === "board" && (
            <span className="hidden text-xs text-muted-foreground lg:inline">
              J K move · H L change stage · E advance · R reject · X select
            </span>
          )}
          {canAdd && (
            <Button size="sm" onClick={() => setAdding(true)}>
              <Plus /> Add candidate
            </Button>
          )}
        </div>
      </div>

      {selected.size > 0 && (
        <div
          className="sticky top-2 z-20 mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-primary/40 bg-card px-4 py-2 shadow-md"
          role="region"
          aria-label="Bulk actions"
        >
          <span className="text-sm font-semibold">{selected.size} selected</span>
          {canMove && (
            <>
              <Select
                className="h-8 w-44 text-xs"
                value=""
                onChange={(e) => e.target.value && moveIds([...selected], e.target.value)}
                aria-label="Move selected to"
              >
                <option value="">Move to...</option>
                {p!.stages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
              <Button size="sm" variant="outline" onClick={() => setRejecting([...selected])}>
                Reject...
              </Button>
            </>
          )}
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            <X /> Clear
          </Button>
        </div>
      )}

      {total === 0 && view === "board" && p!.stages.every((s) => s.count === 0) && (
        <p className="mb-3 rounded-xl bg-muted/60 p-4 text-sm text-muted-foreground">
          No candidates in this job yet. {canAdd ? "Add one to see the board come alive." : ""}
        </p>
      )}

      {view === "board" ? (
        <Board
          pipeline={p!}
          selected={selected}
          focusedId={focusedId}
          onToggle={toggle}
          onToggleAll={toggleAll}
          onFocus={setFocusedId}
          onMove={moveIds}
        />
      ) : (
        <Table
          pipeline={p!}
          jobId={jobId}
          selected={selected}
          onToggle={toggle}
          onToggleAll={toggleAll}
        />
      )}
      {order.length === 0 && null}

      <ConfirmHireDialog
        count={hiring?.ids.length ?? 0}
        open={!!hiring}
        onOpenChange={(v) => !v && setHiring(null)}
        onConfirm={() => {
          if (hiring) move.mutate({ ids: hiring.ids, stageId: hiring.stageId });
          setHiring(null);
          setSelected(new Set());
        }}
      />
      {rejecting && (
        <RejectDialog
          open
          count={rejecting.length}
          name={rejectName}
          busy={reject.isPending}
          onOpenChange={(v) => !v && setRejecting(null)}
          onConfirm={(v) =>
            reject.mutate(
              { ids: rejecting, ...v },
              {
                onSuccess: () => {
                  setRejecting(null);
                  setSelected(new Set());
                },
              },
            )
          }
        />
      )}
      {canAdd && <AddCandidateDialog open={adding} onOpenChange={setAdding} jobId={jobId} />}
      <span className="sr-only">
        Stage names: {p!.stages.map((s) => labelOf(s.name)).join(", ")}
      </span>
    </div>
  );
}

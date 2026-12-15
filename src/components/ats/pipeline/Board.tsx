import { useVirtualizer } from "@tanstack/react-virtual";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef } from "react";
import { Clock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { Card, Pipeline } from "@/lib/ats-types";
import { cn } from "@/lib/utils";
import { ScoreChip, SlaDot, daysSince } from "../ui";

const CARD_H = 92;

function CardView({
  c,
  selected,
  focused,
  onToggle,
  onFocus,
  onDragStart,
}: {
  c: Card;
  selected: boolean;
  focused: boolean;
  onToggle: () => void;
  onFocus: () => void;
  onDragStart: (e: React.DragEvent) => void;
}) {
  const navigate = useNavigate();
  const days = daysSince(c.stage_entered_at);
  return (
    <div
      draggable
      data-card-id={c.id}
      onDragStart={onDragStart}
      onClick={onFocus}
      onDoubleClick={() =>
        navigate({ to: "/candidates/$candidateId", params: { candidateId: c.candidate_id } })
      }
      className={cn(
        "group relative h-[84px] cursor-grab rounded-xl border bg-card px-3 py-2 text-left shadow-sm active:cursor-grabbing",
        selected ? "border-primary bg-accent/50" : "border-border",
        focused && "ring-2 ring-ring",
      )}
    >
      <div className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggle}
          onClick={(e) => e.stopPropagation()}
          aria-label={`Select ${c.full_name}`}
          className="mt-0.5 size-4 shrink-0 accent-[var(--primary)]"
        />
        <button
          type="button"
          tabIndex={-1}
          onClick={(e) => {
            e.stopPropagation();
            navigate({ to: "/candidates/$candidateId", params: { candidateId: c.candidate_id } });
          }}
          className="min-w-0 flex-1 truncate text-left text-sm font-bold hover:underline"
        >
          {c.full_name}
        </button>
        <SlaDot state={c.sla_state} />
      </div>
      <p className="ml-6 truncate text-xs text-muted-foreground">
        {c.headline ?? c.current_title ?? c.current_company ?? "No headline yet"}
      </p>
      <div className="ml-6 mt-1.5 flex items-center gap-1.5 overflow-hidden">
        {c.match_score !== undefined && <ScoreChip score={c.match_score} />}
        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
          <Clock className="size-3" /> {days}d
        </span>
        {c.tags?.slice(0, 1).map((t) => (
          <Badge key={t} variant="muted" className="max-w-20 truncate">
            {t}
          </Badge>
        ))}
      </div>
    </div>
  );
}

function Column({
  stage,
  cards,
  selected,
  focusedId,
  onToggle,
  onFocus,
  onDropIds,
  onToggleAll,
}: {
  stage: Pipeline["stages"][number];
  cards: Card[];
  selected: Set<string>;
  focusedId: string | null;
  onToggle: (id: string) => void;
  onFocus: (id: string) => void;
  onDropIds: (ids: string[], stageId: string) => void;
  onToggleAll: (ids: string[], on: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({
    count: cards.length,
    getScrollElement: () => ref.current,
    estimateSize: () => CARD_H,
    overscan: 8,
  });
  useEffect(() => {
    const i = cards.findIndex((c) => c.id === focusedId);
    if (i >= 0) v.scrollToIndex(i, { align: "auto" });
  }, [focusedId]); // eslint-disable-line react-hooks/exhaustive-deps
  const allOn = cards.length > 0 && cards.every((c) => selected.has(c.id));
  return (
    <section
      aria-label={`${stage.name}, ${cards.length} candidates`}
      className="flex w-72 shrink-0 flex-col rounded-2xl bg-muted/70"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        try {
          const ids = JSON.parse(e.dataTransfer.getData("application/x-magnet-cards")) as string[];
          if (ids.length) onDropIds(ids, stage.id);
        } catch {
          /* not one of ours */
        }
      }}
    >
      <header className="flex items-center gap-2 px-3 py-2.5">
        <input
          type="checkbox"
          checked={allOn}
          onChange={() =>
            onToggleAll(
              cards.map((c) => c.id),
              !allOn,
            )
          }
          aria-label={`Select all in ${stage.name}`}
          className="size-4 accent-[var(--primary)]"
        />
        <h3 className="min-w-0 flex-1 truncate font-display text-sm font-bold">{stage.name}</h3>
        <Badge variant="muted">{cards.length}</Badge>
      </header>
      <div className="px-3 pb-1 text-[11px] text-muted-foreground">
        {stage.sla_hours
          ? `Aim for ${stage.sla_hours >= 48 ? `${Math.round(stage.sla_hours / 24)} days` : `${stage.sla_hours} hours`}`
          : "No time limit"}
        {stage.requires_scorecard ? " · scorecard needed" : ""}
      </div>
      <div
        ref={ref}
        className="h-[calc(100dvh-24rem-var(--strip-h,0px))] min-h-80 overflow-y-auto px-2 pb-2"
        data-column={stage.name}
      >
        {cards.length === 0 ? (
          <p className="m-2 rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
            Drop candidates here
          </p>
        ) : (
          <div style={{ height: v.getTotalSize(), position: "relative" }}>
            {v.getVirtualItems().map((vi) => {
              const c = cards[vi.index];
              return (
                <div
                  key={c.id}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    right: 0,
                    height: CARD_H,
                    transform: `translateY(${vi.start}px)`,
                  }}
                >
                  <CardView
                    c={c}
                    selected={selected.has(c.id)}
                    focused={focusedId === c.id}
                    onToggle={() => onToggle(c.id)}
                    onFocus={() => onFocus(c.id)}
                    onDragStart={(e) => {
                      const ids = selected.has(c.id) ? [...selected] : [c.id];
                      e.dataTransfer.setData("application/x-magnet-cards", JSON.stringify(ids));
                      e.dataTransfer.effectAllowed = "move";
                    }}
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}

export function Board({
  pipeline,
  selected,
  focusedId,
  onToggle,
  onToggleAll,
  onFocus,
  onMove,
}: {
  pipeline: Pipeline;
  selected: Set<string>;
  focusedId: string | null;
  onToggle: (id: string) => void;
  onToggleAll: (ids: string[], on: boolean) => void;
  onFocus: (id: string) => void;
  onMove: (ids: string[], stageId: string) => void;
}) {
  const byStage = useMemo(() => {
    const m = new Map<string, Card[]>();
    for (const s of pipeline.stages) m.set(s.id, []);
    for (const c of pipeline.cards) if (c.stage_id) m.get(c.stage_id)?.push(c);
    return m;
  }, [pipeline]);
  return (
    <div
      className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-3 sm:-mx-6 sm:px-6"
      data-testid="board"
    >
      {pipeline.stages.map((s) => (
        <Column
          key={s.id}
          stage={s}
          cards={byStage.get(s.id) ?? []}
          selected={selected}
          focusedId={focusedId}
          onToggle={onToggle}
          onToggleAll={onToggleAll}
          onFocus={onFocus}
          onDropIds={onMove}
        />
      ))}
    </div>
  );
}

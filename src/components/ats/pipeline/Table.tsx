import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  type ColumnDef,
  type ColumnFiltersState,
  type FilterFn,
  type SortingState,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  useReactTable,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, Bookmark, Save, Trash2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { app, qs } from "@/lib/app-api";
import { labelOf } from "@/lib/ats";
import type { Card, Pipeline } from "@/lib/ats-types";
import { ScoreChip, SlaDot, daysSince, months } from "../ui";
import { toast, toastError } from "../toast";
import { Select } from "../ui";

interface ViewRow {
  id: string;
  name: string;
  config: { filters?: ColumnFiltersState; sorting?: SortingState; global?: string };
  mine: boolean;
}

const textFilter: FilterFn<Card> = (row, id, v) =>
  String(row.getValue(id) ?? "")
    .toLowerCase()
    .includes(String(v).toLowerCase());
const exactFilter: FilterFn<Card> = (row, id, v) => String(row.getValue(id) ?? "") === String(v);
const minFilter: FilterFn<Card> = (row, id, v) => Number(row.getValue(id) ?? -1) >= Number(v);
const maxFilter: FilterFn<Card> = (row, id, v) => Number(row.getValue(id) ?? 1e9) <= Number(v);

export function Table({
  pipeline,
  jobId,
  selected,
  onToggle,
  onToggleAll,
}: {
  pipeline: Pipeline;
  jobId: string;
  selected: Set<string>;
  onToggle: (id: string) => void;
  onToggleAll: (ids: string[], on: boolean) => void;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const stageName = useMemo(
    () => new Map(pipeline.stages.map((s) => [s.id, s.name])),
    [pipeline.stages],
  );
  const [sorting, setSorting] = useState<SortingState>([]);
  const [filters, setFilters] = useState<ColumnFiltersState>([]);
  const [global, setGlobal] = useState("");
  const [viewName, setViewName] = useState("");
  const views = useQuery({
    queryKey: ["views", "pipeline", jobId],
    queryFn: () => app<ViewRow[]>(`/views${qs({ scope: "pipeline", job_id: jobId })}`),
  });
  const save = useMutation({
    mutationFn: () =>
      app("/views", {
        method: "POST",
        body: {
          scope: "pipeline",
          job_id: jobId,
          name: viewName.trim(),
          config: { filters, sorting, global },
        },
      }),
    onSuccess: () => {
      toast("View saved");
      setViewName("");
      qc.invalidateQueries({ queryKey: ["views", "pipeline", jobId] });
    },
    onError: toastError,
  });
  const del = useMutation({
    mutationFn: (id: string) => app(`/views/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["views", "pipeline", jobId] }),
  });

  const sources = useMemo(
    () => [...new Set(pipeline.cards.map((c) => c.source).filter(Boolean))] as string[],
    [pipeline.cards],
  );
  const hasInternal = pipeline.cards.length === 0 || "match_score" in pipeline.cards[0];

  const columns = useMemo<ColumnDef<Card>[]>(() => {
    const cols: ColumnDef<Card>[] = [
      {
        id: "select",
        header: () => null,
        cell: ({ row }) => (
          <input
            type="checkbox"
            checked={selected.has(row.original.id)}
            onChange={() => onToggle(row.original.id)}
            aria-label={`Select ${row.original.full_name}`}
            className="size-4 accent-[var(--primary)]"
          />
        ),
        enableSorting: false,
        size: 48,
      },
      {
        id: "name",
        accessorKey: "full_name",
        header: "Name",
        filterFn: textFilter,
        size: 200,
        cell: ({ row }) => <span className="font-semibold">{row.original.full_name}</span>,
      },
      {
        id: "stage",
        accessorFn: (c) => (c.stage_id ? stageName.get(c.stage_id) : "") ?? "",
        header: "Stage",
        filterFn: exactFilter,
        size: 140,
      },
      {
        id: "status",
        accessorKey: "status",
        header: "Status",
        filterFn: exactFilter,
        size: 100,
        cell: ({ getValue }) => <Badge variant="muted">{labelOf(String(getValue()))}</Badge>,
      },
    ];
    if (hasInternal)
      cols.push(
        {
          id: "score",
          accessorFn: (c) => c.match_score ?? null,
          header: "Score",
          filterFn: minFilter,
          size: 80,
          cell: ({ getValue }) => <ScoreChip score={getValue() as number | null} />,
        },
        {
          id: "source",
          accessorFn: (c) => c.source ?? "",
          header: "Source",
          filterFn: exactFilter,
          size: 130,
        },
      );
    cols.push(
      {
        id: "exp",
        accessorFn: (c) => c.total_experience_months,
        header: "Experience",
        filterFn: minFilter,
        size: 100,
        cell: ({ getValue }) => months(getValue() as number | null),
      },
      { id: "city", accessorKey: "city", header: "City", filterFn: textFilter, size: 110 },
    );
    if (hasInternal)
      cols.push(
        {
          id: "notice",
          accessorFn: (c) => c.notice_period_days ?? null,
          header: "Notice",
          filterFn: maxFilter,
          size: 110,
        },
        {
          id: "tags",
          accessorFn: (c) => c.tags?.join(", ") ?? "",
          header: "Tags",
          filterFn: textFilter,
          size: 150,
        },
      );
    cols.push(
      {
        id: "days",
        accessorFn: (c) => daysSince(c.stage_entered_at),
        header: "Days in stage",
        filterFn: minFilter,
        size: 100,
        cell: ({ row, getValue }) => (
          <span className="inline-flex items-center gap-1.5">
            {String(getValue())} <SlaDot state={row.original.sla_state} />
          </span>
        ),
      },
      {
        id: "skills",
        accessorFn: (c) => c.skills.join(", "),
        header: "Skills",
        filterFn: textFilter,
        size: 220,
      },
    );
    return cols;
  }, [selected, onToggle, stageName, hasInternal]);

  const table = useReactTable({
    data: pipeline.cards,
    columns,
    state: { sorting, columnFilters: filters, globalFilter: global },
    onSortingChange: setSorting,
    onColumnFiltersChange: setFilters,
    onGlobalFilterChange: setGlobal,
    globalFilterFn: (row, _id, v) =>
      `${row.original.full_name} ${row.original.headline ?? ""} ${row.original.current_company ?? ""} ${row.original.skills.join(" ")}`
        .toLowerCase()
        .includes(String(v).toLowerCase()),
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (r) => r.id,
  });
  const rows = table.getRowModel().rows;
  const ref = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({
    count: rows.length,
    getScrollElement: () => ref.current,
    estimateSize: () => 44,
    overscan: 12,
  });
  const totalW = table.getAllLeafColumns().reduce((s, c) => s + c.getSize(), 0);
  const filterOf = (id: string) =>
    (filters.find((f) => f.id === id)?.value as string | undefined) ?? "";
  const setFilter = (id: string, value: string) =>
    setFilters((fs) => [
      ...fs.filter((f) => f.id !== id),
      ...(value === "" ? [] : [{ id, value }]),
    ]);

  const filterCell = (id: string) => {
    if (id === "stage")
      return (
        <Select
          value={filterOf(id)}
          onChange={(e) => setFilter(id, e.target.value)}
          className="h-8 text-xs"
          aria-label="Filter by stage"
        >
          <option value="">All</option>
          {pipeline.stages.map((s) => (
            <option key={s.id}>{s.name}</option>
          ))}
        </Select>
      );
    if (id === "status")
      return (
        <Select
          value={filterOf(id)}
          onChange={(e) => setFilter(id, e.target.value)}
          className="h-8 text-xs"
          aria-label="Filter by status"
        >
          <option value="">All</option>
          {["active", "rejected", "withdrawn", "hired"].map((s) => (
            <option key={s} value={s}>
              {labelOf(s)}
            </option>
          ))}
        </Select>
      );
    if (id === "source")
      return (
        <Select
          value={filterOf(id)}
          onChange={(e) => setFilter(id, e.target.value)}
          className="h-8 text-xs"
          aria-label="Filter by source"
        >
          <option value="">All</option>
          {sources.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </Select>
      );
    if (["score", "exp", "days"].includes(id))
      return (
        <Input
          type="number"
          min={0}
          placeholder="min"
          value={filterOf(id)}
          onChange={(e) => setFilter(id, e.target.value)}
          className="h-8 text-xs"
          aria-label={`Minimum ${id}`}
        />
      );
    if (id === "notice")
      return (
        <Input
          type="number"
          min={0}
          placeholder="max"
          value={filterOf(id)}
          onChange={(e) => setFilter(id, e.target.value)}
          className="h-8 text-xs"
          aria-label="Maximum notice period"
        />
      );
    if (id === "select") return null;
    return (
      <Input
        value={filterOf(id)}
        onChange={(e) => setFilter(id, e.target.value)}
        placeholder="Filter"
        className="h-8 text-xs"
        aria-label={`Filter ${id}`}
      />
    );
  };

  return (
    <div data-testid="table-view">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Input
          value={global}
          onChange={(e) => setGlobal(e.target.value)}
          placeholder="Search name, company, skill"
          className="h-9 max-w-64"
          aria-label="Search the table"
        />
        <span className="text-sm text-muted-foreground">
          {rows.length} of {pipeline.cards.length}
        </span>
        {(filters.length > 0 || global) && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setFilters([]);
              setGlobal("");
            }}
          >
            Clear filters
          </Button>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {views.data?.map((vw) => (
            <span
              key={vw.id}
              className="inline-flex items-center rounded-lg border border-input bg-card text-xs"
            >
              <button
                className="inline-flex items-center gap-1 px-2 py-1.5 font-semibold hover:bg-accent"
                onClick={() => {
                  setFilters(vw.config.filters ?? []);
                  setSorting(vw.config.sorting ?? []);
                  setGlobal(vw.config.global ?? "");
                }}
              >
                <Bookmark className="size-3" /> {vw.name}
              </button>
              {vw.mine && (
                <button
                  aria-label={`Delete view ${vw.name}`}
                  className="px-1.5 py-1.5 text-muted-foreground hover:text-pole-text"
                  onClick={() => del.mutate(vw.id)}
                >
                  <Trash2 className="size-3" />
                </button>
              )}
            </span>
          ))}
          <Input
            value={viewName}
            onChange={(e) => setViewName(e.target.value)}
            placeholder="Name this view"
            className="h-8 w-36 text-xs"
            aria-label="View name"
          />
          <Button
            size="sm"
            variant="outline"
            disabled={!viewName.trim() || save.isPending}
            onClick={() => save.mutate()}
          >
            <Save /> Save view
          </Button>
        </div>
      </div>
      <div
        ref={ref}
        className="h-[calc(100dvh-26rem-var(--strip-h,0px))] min-h-80 overflow-auto rounded-2xl border border-border bg-card"
      >
        <div style={{ width: totalW, minWidth: "100%" }}>
          <div className="sticky top-0 z-10 bg-card">
            {table.getHeaderGroups().map((hg) => (
              <div key={hg.id} className="flex border-b border-border">
                {hg.headers.map((h) => (
                  <div key={h.id} style={{ width: h.getSize() }} className="shrink-0 px-3 pt-2">
                    {h.column.id === "select" ? (
                      <input
                        type="checkbox"
                        aria-label="Select all shown"
                        checked={rows.length > 0 && rows.every((r) => selected.has(r.id))}
                        onChange={(e) =>
                          onToggleAll(
                            rows.map((r) => r.id),
                            e.target.checked,
                          )
                        }
                        className="size-4 accent-[var(--primary)]"
                      />
                    ) : (
                      <button
                        className="mb-1 inline-flex items-center gap-1 text-xs font-bold uppercase tracking-wide text-muted-foreground"
                        onClick={h.column.getToggleSortingHandler()}
                      >
                        {flexRender(h.column.columnDef.header, h.getContext())}
                        {h.column.getIsSorted() === "asc" ? (
                          <ArrowUp className="size-3" />
                        ) : h.column.getIsSorted() === "desc" ? (
                          <ArrowDown className="size-3" />
                        ) : null}
                      </button>
                    )}
                    <div className="pb-2">{filterCell(h.column.id)}</div>
                  </div>
                ))}
              </div>
            ))}
          </div>
          <div style={{ height: v.getTotalSize(), position: "relative" }}>
            {v.getVirtualItems().map((vi) => {
              const row = rows[vi.index];
              return (
                <div
                  key={row.id}
                  onDoubleClick={() =>
                    navigate({
                      to: "/candidates/$candidateId",
                      params: { candidateId: row.original.candidate_id },
                    })
                  }
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    height: 44,
                    transform: `translateY(${vi.start}px)`,
                  }}
                  className="flex w-full items-center border-b border-border/60 text-sm hover:bg-accent/40"
                >
                  {row.getVisibleCells().map((cell) => (
                    <div
                      key={cell.id}
                      style={{ width: cell.column.getSize() }}
                      className="shrink-0 truncate px-3"
                    >
                      {flexRender(
                        cell.column.columnDef.cell ?? ((c) => c.getValue() as never),
                        cell.getContext(),
                      )}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
          {rows.length === 0 && (
            <p className="p-6 text-center text-sm text-muted-foreground">
              No one matches these filters.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

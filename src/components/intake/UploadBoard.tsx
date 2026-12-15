import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useVirtualizer } from "@tanstack/react-virtual";
import { AlertTriangle, FileUp, FolderUp, RefreshCw, ShieldAlert, Upload, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { Field, Select, fieldCls } from "@/components/ats/ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { app, appPage } from "@/lib/app-api";
import type { Pool } from "@/lib/ats-types";
import type { IntakeBatch, IntakeCounts, IntakeItem } from "@/lib/intake-types";
import { cn } from "@/lib/utils";
import { SoftEmpty, StatusBadge, bytesText, pct } from "./status";

const MAX_FILE = 25 * 1024 * 1024;
const GROUP_FILES = 25;
const GROUP_BYTES = 40 * 1024 * 1024;

interface Group {
  files: File[];
  state: "waiting" | "sending" | "sent" | "error";
  message?: string;
}

async function readEntries(entry: FileSystemEntry, out: File[], depth = 0): Promise<void> {
  if (depth > 6) return;
  if (entry.isFile) {
    await new Promise<void>((res) =>
      (entry as FileSystemFileEntry).file(
        (f) => (out.push(f), res()),
        () => res(),
      ),
    );
  } else if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((res) =>
        reader.readEntries(res, () => res([])),
      );
      if (!batch.length) break;
      for (const e of batch) await readEntries(e, out, depth + 1);
    }
  }
}

/** Live view of one batch: counts and items, pushed by server-sent events with a polling fallback. */
function useLiveBatch(id: string | null) {
  const qc = useQueryClient();
  const [counts, setCounts] = useState<IntakeCounts | null>(null);
  const [items, setItems] = useState<Map<string, IntakeItem>>(new Map());
  const [live, setLive] = useState<"live" | "polling" | "off">("off");
  const batch = useQuery({
    queryKey: ["intake", "batch", id],
    queryFn: () => app<IntakeBatch>(`/intake/batches/${id}`),
    enabled: !!id,
  });
  useEffect(() => {
    setCounts(null);
    setItems(new Map());
    if (!id) return;
    let stop = false;
    let es: EventSource | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    let since: string | undefined;
    const merge = (p: { counts: IntakeCounts; items: IntakeItem[]; as_of?: string }) => {
      setCounts(p.counts);
      setItems((m) => {
        const n = new Map(m);
        for (const i of p.items) n.set(i.id, i);
        return n;
      });
      if (p.as_of) since = p.as_of;
    };
    (async () => {
      let cursor: number | null = 0;
      while (cursor !== null && !stop) {
        const page: { data: IntakeItem[]; next_cursor: string | null } = await appPage<IntakeItem>(
          `/intake/batches/${id}/items?limit=500${cursor ? `&cursor=${cursor}` : ""}`,
        );
        setItems((m) => {
          const n = new Map(m);
          for (const i of page.data) n.set(i.id, i);
          return n;
        });
        cursor = page.next_cursor ? Number(page.next_cursor) : null;
      }
      const first = await app<{ counts: IntakeCounts; items: IntakeItem[]; as_of: string }>(
        `/intake/batches/${id}/progress`,
      );
      if (stop) return;
      setCounts(first.counts);
      since = first.as_of;
      const startPolling = () => {
        setLive("polling");
        poll = setInterval(async () => {
          try {
            merge(
              await app(
                `/intake/batches/${id}/progress${since ? `?since=${encodeURIComponent(since)}` : ""}`,
              ),
            );
          } catch {
            /* try again on the next tick */
          }
        }, 3000);
      };
      if (typeof EventSource === "undefined") return startPolling();
      es = new EventSource(
        `/api/intake/batches/${id}/events${since ? `?since=${encodeURIComponent(since)}` : ""}`,
      );
      es.onopen = () => setLive("live");
      es.addEventListener("progress", (ev) => merge(JSON.parse((ev as MessageEvent).data)));
      es.addEventListener("done", () => {
        es?.close();
        setLive("off");
        qc.invalidateQueries({ queryKey: ["intake"] });
      });
      es.onerror = () => {
        es?.close();
        es = null;
        if (!stop && !poll) startPolling();
      };
    })().catch(toastError);
    return () => {
      stop = true;
      es?.close();
      if (poll) clearInterval(poll);
    };
  }, [id, qc]);
  return { batch: batch.data, counts: counts ?? batch.data?.counts ?? null, items, live };
}

export function UploadBoard({
  batchId,
  onBatch,
}: {
  batchId: string | null;
  onBatch: (id: string | null) => void;
}) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [queue, setQueue] = useState<File[]>([]);
  const [rejected, setRejected] = useState<{ name: string; reason: string }[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [name, setName] = useState("");
  const [jobId, setJobId] = useState("");
  const [poolId, setPoolId] = useState("");
  const [filter, setFilter] = useState<string>("");
  const jobs = useQuery({
    queryKey: ["jobs", "open-list"],
    queryFn: () => app<{ id: string; title: string }[]>("/jobs?status=open"),
  });
  const pools = useQuery({ queryKey: ["pools"], queryFn: () => app<Pool[]>("/pools") });
  const recent = useQuery({
    queryKey: ["intake", "batches"],
    queryFn: () => appPage<IntakeBatch>("/intake/batches?limit=8"),
    refetchInterval: batchId ? false : 10_000,
  });
  const { batch, counts, items, live } = useLiveBatch(batchId);

  const add = useCallback((files: File[]) => {
    const ok: File[] = [];
    const bad: { name: string; reason: string }[] = [];
    for (const f of files) {
      if (f.size === 0) bad.push({ name: f.name, reason: "The file is empty." });
      else if (f.size > MAX_FILE) bad.push({ name: f.name, reason: "Larger than 25 MB." });
      else ok.push(f);
    }
    setQueue((q) => [...q, ...ok]);
    setRejected((r) => [...r, ...bad]);
  }, []);

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDrag(false);
    const out: File[] = [];
    const entries = [...(e.dataTransfer.items ?? [])]
      .map((i) => i.webkitGetAsEntry?.())
      .filter(Boolean) as FileSystemEntry[];
    if (entries.length) for (const en of entries) await readEntries(en, out);
    else out.push(...e.dataTransfer.files);
    add(out);
  };

  const start = useMutation({
    mutationFn: async () => {
      let id = batchId;
      if (!id) {
        const b = await app<IntakeBatch>("/intake/batches", {
          method: "POST",
          body: { name: name || undefined, job_id: jobId || null, pool_id: poolId || null },
        });
        id = b.id;
        onBatch(id);
      }
      const files = queue;
      const gs: Group[] = [];
      let cur: File[] = [];
      let size = 0;
      for (const f of files) {
        if (cur.length >= GROUP_FILES || size + f.size > GROUP_BYTES) {
          gs.push({ files: cur, state: "waiting" });
          cur = [];
          size = 0;
        }
        cur.push(f);
        size += f.size;
      }
      if (cur.length) gs.push({ files: cur, state: "waiting" });
      setGroups(gs);
      setQueue([]);
      await sendGroups(id, gs);
    },
    onError: toastError,
  });

  async function sendGroups(id: string, gs: Group[]) {
    let next = 0;
    const worker = async () => {
      for (;;) {
        const i = next++;
        if (i >= gs.length) return;
        await sendOne(id, gs, i);
      }
    };
    await Promise.all([worker(), worker()]);
    qc.invalidateQueries({ queryKey: ["intake"] });
  }
  async function sendOne(id: string, gs: Group[], i: number) {
    const set = (p: Partial<Group>) =>
      setGroups((cur) => cur.map((g, k) => (k === i ? { ...g, ...p } : g)));
    set({ state: "sending", message: undefined });
    try {
      const fd = new FormData();
      for (const f of gs[i].files) fd.append("files", f, f.name);
      const res = await fetch(`/api/app/intake/batches/${id}/upload`, {
        method: "POST",
        body: fd,
        credentials: "same-origin",
      });
      const json = (await res.json().catch(() => ({}))) as {
        data?: { rejected?: { filename: string; reason: string }[] };
        error?: { message?: string };
      };
      if (!res.ok) throw new Error(json.error?.message ?? `Upload failed (${res.status})`);
      for (const r of json.data?.rejected ?? [])
        setRejected((x) => [...x, { name: r.filename, reason: r.reason }]);
      set({ state: "sent" });
    } catch (e) {
      set({ state: "error", message: e instanceof Error ? e.message : "Upload failed" });
    }
  }
  const retryGroup = (i: number) => batchId && sendOne(batchId, groups, i);

  const retry = useMutation({
    mutationFn: () =>
      app<{ retried: number }>(`/intake/batches/${batchId}/retry`, { method: "POST", body: {} }),
    onSuccess: (r) => {
      toast(r.retried ? `Retrying ${r.retried} files` : "Nothing to retry");
      qc.invalidateQueries({ queryKey: ["intake"] });
    },
    onError: toastError,
  });

  const rows = useMemo(() => {
    const all = [...items.values()].sort((a, b) => a.seq - b.seq);
    if (!filter) return all;
    if (filter === "in_progress")
      return all.filter((i) => ["queued", "scanning", "parsing", "extracting"].includes(i.status));
    if (filter === "failed") return all.filter((i) => ["failed", "blocked"].includes(i.status));
    if (filter === "parsed") return all.filter((i) => i.status === "processed");
    return all.filter((i) => i.status === filter);
  }, [items, filter]);

  const scroller = useRef<HTMLDivElement>(null);
  const virt = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => 52,
    overscan: 12,
  });
  const sending = groups.some((g) => g.state === "sending" || g.state === "waiting");
  const sentFiles = groups
    .filter((g) => g.state === "sent")
    .reduce((s, g) => s + g.files.length, 0);
  const totalFiles = groups.reduce((s, g) => s + g.files.length, 0);
  const done = counts ? counts.parsed + counts.needs_review + counts.duplicate + counts.failed : 0;
  const total = counts?.total ?? 0;

  const tiles: { key: string; label: string; n: number; tone: string }[] = counts
    ? [
        {
          key: "in_progress",
          label: "In progress",
          n: counts.in_progress,
          tone: "text-primary-text",
        },
        { key: "parsed", label: "Parsed", n: counts.parsed, tone: "text-success-text" },
        {
          key: "needs_review",
          label: "Needs review",
          n: counts.needs_review,
          tone: "text-warning-text",
        },
        {
          key: "duplicate",
          label: "Duplicate",
          n: counts.duplicate,
          tone: "text-muted-foreground",
        },
        { key: "failed", label: "Failed", n: counts.failed, tone: "text-pole-text" },
      ]
    : [];

  return (
    <div className="space-y-5">
      <section className="surface-card space-y-4 p-5" aria-label="Upload resumes">
        <div
          onDragOver={(e) => (e.preventDefault(), setDrag(true))}
          onDragLeave={() => setDrag(false)}
          onDrop={onDrop}
          className={cn(
            "grid place-items-center gap-3 rounded-2xl border-2 border-dashed p-8 text-center transition-colors",
            drag ? "border-primary bg-accent/60" : "border-input bg-accent/20",
          )}
        >
          <Upload className="size-8 text-primary-text" aria-hidden />
          <div>
            <p className="font-display text-lg font-bold">Drop resumes here</p>
            <p className="text-sm text-muted-foreground">
              Hundreds of files, whole folders or a ZIP. PDF, Word, RTF, text, HTML, email and
              pictures (scans and photos are read with OCR).
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            <Button variant="outline" onClick={() => input.current?.click()}>
              <FileUp /> Choose files
            </Button>
            <Button variant="outline" onClick={() => folder.current?.click()}>
              <FolderUp /> Choose a folder
            </Button>
          </div>
          <input
            ref={input}
            type="file"
            multiple
            hidden
            onChange={(e) => (add([...(e.target.files ?? [])]), (e.target.value = ""))}
            aria-label="Choose resume files"
          />
          <input
            ref={folder}
            type="file"
            multiple
            hidden
            {...({ webkitdirectory: "" } as object)}
            onChange={(e) => (add([...(e.target.files ?? [])]), (e.target.value = ""))}
            aria-label="Choose a folder of resumes"
          />
          <p className="text-xs text-muted-foreground">
            Limits: 2,000 files per batch, 25 MB per file, ZIP up to 2,000 files and 1 GB unpacked.
            Files already sent are skipped, so you can drop the same folder again to continue.
          </p>
        </div>

        {(queue.length > 0 || rejected.length > 0) && (
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-3">
              <p className="text-sm font-semibold">
                {queue.length} files ready ({bytesText(queue.reduce((s, f) => s + f.size, 0))})
              </p>
              {!batchId && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Batch name" hint="Optional">
                    <input
                      className={fieldCls}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Campus drive, October"
                    />
                  </Field>
                  <Field label="Add to a job">
                    <Select value={jobId} onChange={(e) => setJobId(e.target.value)}>
                      <option value="">No job (talent pool only)</option>
                      {(jobs.data ?? []).map((j) => (
                        <option key={j.id} value={j.id}>
                          {j.title}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Add to a talent pool" className="sm:col-span-2">
                    <Select value={poolId} onChange={(e) => setPoolId(e.target.value)}>
                      <option value="">General talent pool (no pool)</option>
                      {(pools.data ?? []).map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
              )}
              <div className="flex gap-2">
                <Button onClick={() => start.mutate()} disabled={!queue.length || start.isPending}>
                  <Upload /> {start.isPending ? "Sending..." : `Upload ${queue.length} files`}
                </Button>
                <Button variant="ghost" onClick={() => setQueue([])}>
                  Clear
                </Button>
              </div>
            </div>
            {rejected.length > 0 && (
              <div className="rounded-xl border border-pole/30 bg-pole/5 p-3 text-sm">
                <p className="mb-1 flex items-center gap-1 font-semibold text-pole-text">
                  <AlertTriangle className="size-4" /> {rejected.length} not accepted
                </p>
                <ul className="max-h-32 space-y-0.5 overflow-auto text-xs">
                  {rejected.slice(0, 60).map((r, i) => (
                    <li key={i}>
                      <span className="font-medium">{r.name}</span>: {r.reason}
                    </li>
                  ))}
                </ul>
                <button className="mt-1 text-xs underline" onClick={() => setRejected([])}>
                  Hide
                </button>
              </div>
            )}
          </div>
        )}

        {groups.length > 0 && (
          <div aria-live="polite" className="rounded-xl bg-accent/40 p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold">
                {sending ? "Sending" : "Sent"} {sentFiles} of {totalFiles} files
              </span>
              {groups.some((g) => g.state === "error") && (
                <span className="text-pole-text">
                  Some groups did not go through. Retry them below.
                </span>
              )}
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {groups.map((g, i) => (
                <button
                  key={i}
                  type="button"
                  disabled={g.state !== "error"}
                  onClick={() => retryGroup(i)}
                  title={g.message ?? `${g.files.length} files`}
                  className={cn(
                    "rounded-md px-2 py-1 text-xs font-semibold",
                    g.state === "sent" && "bg-success/15 text-success-text",
                    g.state === "sending" && "bg-primary/15 text-primary-text",
                    g.state === "waiting" && "bg-muted text-muted-foreground",
                    g.state === "error" && "bg-pole/15 text-pole-text",
                  )}
                >
                  {g.files.length} files{g.state === "error" ? " - retry" : ""}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {!batchId && (
        <section className="surface-card p-5" aria-label="Recent batches">
          <h2 className="mb-3 font-display text-base font-bold">Recent batches</h2>
          {(recent.data?.data.length ?? 0) === 0 ? (
            <SoftEmpty
              title="No uploads yet"
              text="Drop a few resumes above to see them being read, one by one."
            />
          ) : (
            <ul className="divide-y divide-border">
              {recent.data!.data.map((b) => (
                <li key={b.id}>
                  <button
                    className="flex w-full flex-wrap items-center justify-between gap-2 py-3 text-left hover:bg-accent/30"
                    onClick={() => onBatch(b.id)}
                  >
                    <span>
                      <span className="font-semibold">{b.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {b.job_title
                          ? `Job: ${b.job_title}`
                          : b.pool_name
                            ? `Pool: ${b.pool_name}`
                            : "No job"}{" "}
                        ·{" "}
                        {new Date(b.created_at).toLocaleString("en-IN", {
                          day: "numeric",
                          month: "short",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </span>
                    <span className="flex flex-wrap gap-1.5 text-xs">
                      <Badge variant="success">{b.counts.parsed} parsed</Badge>
                      {b.counts.needs_review > 0 && (
                        <Badge variant="warning">{b.counts.needs_review} to review</Badge>
                      )}
                      {b.counts.failed > 0 && (
                        <Badge variant="pole">{b.counts.failed} failed</Badge>
                      )}
                      {b.counts.in_progress > 0 && (
                        <Badge>{b.counts.in_progress} in progress</Badge>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {batchId && (
        <section className="surface-card space-y-4 p-5" aria-label="Progress board">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-bold">{batch?.name ?? "Batch"}</h2>
              <p className="text-sm text-muted-foreground">
                {batch?.job_title
                  ? `Added to ${batch.job_title}`
                  : batch?.pool_name
                    ? `Added to pool ${batch.pool_name}`
                    : "Not tied to a job"}{" "}
                ·{" "}
                {live === "live"
                  ? "Live"
                  : live === "polling"
                    ? "Updating every few seconds"
                    : counts && counts.in_progress === 0
                      ? "Finished"
                      : "Connecting"}
              </p>
            </div>
            <div className="flex gap-2">
              {(counts?.failed ?? 0) > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => retry.mutate()}
                  disabled={retry.isPending}
                >
                  <RefreshCw /> Retry failed
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => (onBatch(null), setGroups([]), setFilter(""))}
              >
                <X /> Close board
              </Button>
            </div>
          </div>
          {counts && (
            <>
              <div
                className="h-2 overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-valuenow={done}
                aria-valuemin={0}
                aria-valuemax={total}
                aria-label="Batch progress"
              >
                <div
                  className="h-full bg-primary transition-all"
                  style={{ width: `${total ? (done / total) * 100 : 0}%` }}
                />
              </div>
              <p className="text-sm text-muted-foreground">
                {done} of {total} files done
              </p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {tiles.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setFilter(filter === t.key ? "" : t.key)}
                    aria-pressed={filter === t.key}
                    className={cn(
                      "rounded-xl border p-3 text-left transition-colors",
                      filter === t.key
                        ? "border-primary bg-accent"
                        : "border-border hover:bg-accent/40",
                    )}
                  >
                    <span className={cn("block font-display text-2xl font-extrabold", t.tone)}>
                      {t.n}
                    </span>
                    <span className="text-xs font-semibold text-muted-foreground">{t.label}</span>
                  </button>
                ))}
              </div>
            </>
          )}
          <div
            ref={scroller}
            className="max-h-[28rem] overflow-auto rounded-xl border border-border"
            role="table"
            aria-label="Files in this batch"
          >
            {rows.length === 0 ? (
              <p className="p-6 text-center text-sm text-muted-foreground">
                {items.size === 0 ? "Waiting for the first files..." : "No files with this status."}
              </p>
            ) : (
              <div style={{ height: virt.getTotalSize(), position: "relative" }}>
                {virt.getVirtualItems().map((v) => {
                  const i = rows[v.index];
                  return (
                    <div
                      key={i.id}
                      role="row"
                      className="absolute left-0 right-0 flex items-center gap-3 border-b border-border px-3 text-sm"
                      style={{ top: v.start, height: v.size }}
                    >
                      <StatusBadge status={i.status} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">
                          {i.name ? `${i.name} · ` : ""}
                          <span className={i.name ? "font-normal text-muted-foreground" : ""}>
                            {i.filename}
                          </span>
                        </p>
                        {(i.reason || i.status === "processed") && (
                          <p className="truncate text-xs text-muted-foreground">
                            {i.reason ?? `${pct(i.quality)} sure about the fields`}
                          </p>
                        )}
                      </div>
                      {i.security_flags > 0 && (
                        <Badge variant="pole" title="Possible manipulation attempt">
                          <ShieldAlert className="size-3" /> Manipulation
                        </Badge>
                      )}
                      <span className="hidden text-xs text-muted-foreground sm:block">
                        {bytesText(i.size_bytes)}
                      </span>
                      {i.candidate_id && (
                        <Link
                          to="/candidates/$candidateId"
                          params={{ candidateId: i.candidate_id }}
                          className="text-xs font-semibold text-primary-text hover:underline"
                        >
                          Open
                        </Link>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

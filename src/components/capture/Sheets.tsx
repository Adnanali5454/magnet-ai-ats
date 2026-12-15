import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Field, Select, fieldCls } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { app, appPage } from "@/lib/app-api";
import { ago, type Any } from "./shared";

export default function Sheets({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const syncs = useQuery({
    queryKey: ["capture", "sheets"],
    queryFn: () => app<{ syncs: Any[] }>("/capture/sheets"),
  });
  const jobs = useQuery({
    queryKey: ["capture", "jobs"],
    queryFn: () => appPage<Any>("/jobs?status=open"),
  });
  const [f, setF] = useState({
    provider: "google_sheets",
    name: "",
    sheet_ref: "",
    tab: "Sheet1",
    direction: "import",
    job_id: "",
  });
  const create = useMutation({
    mutationFn: () =>
      app<Any>("/capture/sheets", { method: "POST", body: { ...f, job_id: f.job_id || null } }),
    onSuccess: () => {
      toast("Sync added");
      setF({ ...f, name: "", sheet_ref: "" });
      void qc.invalidateQueries({ queryKey: ["capture", "sheets"] });
    },
    onError: toastError,
  });
  const run = useMutation({
    mutationFn: (v: { id: string; dry: boolean }) =>
      app<Any>(`/capture/sheets/${v.id}/run`, { method: "POST", body: { dry_run: v.dry } }),
    onSuccess: (r) => {
      toast(
        r.dry_run
          ? `Would read ${r.rows ?? 0} rows (${r.invalid ?? 0} not usable)`
          : r.direction === "export"
            ? `Wrote ${r.written} rows`
            : `Read ${r.rows} rows: ${r.recorded} new, ${r.duplicates} already known`,
      );
      void qc.invalidateQueries({ queryKey: ["capture"] });
    },
    onError: toastError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => app<Any>(`/capture/sheets/${id}`, { method: "DELETE" }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["capture", "sheets"] }),
    onError: toastError,
  });
  const jobList: Any[] = jobs.data?.data ?? [];
  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_22rem]">
      <div>
        {syncs.isPending ? (
          <Skeleton className="h-32 w-full" />
        ) : (syncs.data?.syncs ?? []).length === 0 ? (
          <p className="surface-card p-4 text-sm text-muted-foreground">
            No sheets are connected yet. Import means rows become candidates; export writes a
            snapshot of one job's pipeline (names only, no contact details).
          </p>
        ) : (
          <ul className="space-y-3">
            {syncs.data!.syncs.map((s) => (
              <li key={s.id} className="surface-card p-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">{s.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {s.provider === "google_sheets" ? "Google Sheets" : "Excel Online"},{" "}
                    {s.direction}, every {s.every_minutes} min
                  </span>
                </div>
                <div className="text-xs text-muted-foreground">Last run {ago(s.last_sync_at)}</div>
                {s.last_error && <div className="text-xs text-pole-text">{s.last_error}</div>}
                {canManage && (
                  <div className="mt-2 flex gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={run.isPending}
                      onClick={() => run.mutate({ id: s.id, dry: true })}
                    >
                      Check
                    </Button>
                    <Button
                      size="sm"
                      disabled={run.isPending}
                      onClick={() => run.mutate({ id: s.id, dry: false })}
                    >
                      Run now
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => remove.mutate(s.id)}>
                      Remove
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      {canManage && (
        <form
          className="surface-card space-y-3 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <div className="font-semibold">Add a sheet</div>
          <Field label="Name">
            <input
              className={fieldCls}
              value={f.name}
              onChange={(e) => setF({ ...f, name: e.target.value })}
              required
              minLength={2}
            />
          </Field>
          <Field label="Where">
            <Select value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value })}>
              <option value="google_sheets">Google Sheets</option>
              <option value="excel_online">Excel Online</option>
            </Select>
          </Field>
          <Field
            label={
              f.provider === "google_sheets" ? "Spreadsheet id" : "Workbook (drive id/item id)"
            }
          >
            <input
              className={fieldCls}
              value={f.sheet_ref}
              onChange={(e) => setF({ ...f, sheet_ref: e.target.value })}
              required
            />
          </Field>
          <Field label="Tab">
            <input
              className={fieldCls}
              value={f.tab}
              onChange={(e) => setF({ ...f, tab: e.target.value })}
            />
          </Field>
          <Field label="Direction">
            <Select value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value })}>
              <option value="import">Import rows as candidates</option>
              <option value="export">Export a job's pipeline</option>
            </Select>
          </Field>
          <Field label="Job">
            <Select
              value={f.job_id}
              onChange={(e) => setF({ ...f, job_id: e.target.value })}
              required={f.direction === "export"}
            >
              <option value="">
                {f.direction === "export" ? "Choose a job" : "Talent pool only"}
              </option>
              {jobList.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.title}
                </option>
              ))}
            </Select>
          </Field>
          <Button type="submit" disabled={create.isPending}>
            Add sync
          </Button>
        </form>
      )}
    </div>
  );
}

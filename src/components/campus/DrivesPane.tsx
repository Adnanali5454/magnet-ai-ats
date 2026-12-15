/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { Field, Select, dateOnly } from "@/components/ats/ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { app, appPage } from "@/lib/app-api";
import { DRIVE_STATUS_TEXT } from "./shared";
import { DriveDetail } from "./DriveDetail";

export function DrivesPane({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState<string | null>(null);
  const drives = useQuery({
    queryKey: ["campus", "drives"],
    queryFn: () => app<{ drives: any[] }>("/campus/drives"),
  });
  const colleges = useQuery({
    queryKey: ["campus", "colleges"],
    queryFn: () => app<{ colleges: any[] }>("/campus/colleges"),
  });
  const jobs = useQuery({ queryKey: ["jobs", "pick"], queryFn: () => appPage<any>("/jobs") });
  const tests = useQuery({
    queryKey: ["assessments", "pick"],
    queryFn: () => app<{ assessments: any[] }>("/assessments?status=published"),
  });
  const [f, setF] = useState({
    college_id: "",
    job_id: "",
    assessment_id: "",
    name: "",
    starts_at: "",
    ends_at: "",
    registration_closes_at: "",
    venue: "",
  });
  const create = useMutation({
    mutationFn: () =>
      app<any>("/campus/drives", {
        method: "POST",
        body: {
          college_id: f.college_id,
          job_id: f.job_id || undefined,
          assessment_id: f.assessment_id || undefined,
          name: f.name,
          venue: f.venue || undefined,
          starts_at: f.starts_at ? new Date(f.starts_at).toISOString() : undefined,
          ends_at: f.ends_at ? new Date(f.ends_at).toISOString() : undefined,
          registration_closes_at: f.registration_closes_at
            ? new Date(f.registration_closes_at).toISOString()
            : undefined,
        },
      }),
    onSuccess: (d) => {
      toast("Drive created");
      qc.invalidateQueries({ queryKey: ["campus", "drives"] });
      setOpen(d.id);
    },
    onError: toastError,
  });
  return (
    <div className="space-y-6" data-testid="campus-drives">
      {canManage && (
        <section className="surface-card p-4">
          <h2 className="mb-3 font-display text-base font-semibold">New campus drive</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="College">
              <Select
                value={f.college_id}
                onChange={(e) => setF({ ...f, college_id: e.target.value })}
              >
                <option value="">Choose a college</option>
                {(colleges.data?.colleges ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Name">
              <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
            </Field>
            <Field label="Job">
              <Select value={f.job_id} onChange={(e) => setF({ ...f, job_id: e.target.value })}>
                <option value="">Choose a job</option>
                {(jobs.data?.data ?? []).map((j: any) => (
                  <option key={j.id} value={j.id}>
                    {j.title}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Online test (published)">
              <Select
                value={f.assessment_id}
                onChange={(e) => setF({ ...f, assessment_id: e.target.value })}
              >
                <option value="">No test yet</option>
                {(tests.data?.assessments ?? []).map((t: any) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Venue">
              <Input value={f.venue} onChange={(e) => setF({ ...f, venue: e.target.value })} />
            </Field>
            <Field label="Registration closes">
              <Input
                type="datetime-local"
                value={f.registration_closes_at}
                onChange={(e) => setF({ ...f, registration_closes_at: e.target.value })}
              />
            </Field>
            <Field label="Drive starts">
              <Input
                type="datetime-local"
                value={f.starts_at}
                onChange={(e) => setF({ ...f, starts_at: e.target.value })}
              />
            </Field>
            <Field label="Drive ends">
              <Input
                type="datetime-local"
                value={f.ends_at}
                onChange={(e) => setF({ ...f, ends_at: e.target.value })}
              />
            </Field>
          </div>
          <Button
            className="mt-3"
            disabled={!f.college_id || f.name.trim().length < 3 || create.isPending}
            onClick={() => create.mutate()}
          >
            Create drive
          </Button>
        </section>
      )}
      <section>
        <h2 className="mb-2 font-display text-base font-semibold">Drives</h2>
        {(drives.data?.drives ?? []).length === 0 && (
          <p className="text-sm text-muted-foreground">
            No drives yet. Add a college, then create a drive for it.
          </p>
        )}
        <ul className="space-y-2">
          {(drives.data?.drives ?? []).map((d) => (
            <li key={d.id} className="surface-card p-3" data-testid="drive-row">
              <button
                className="flex w-full flex-wrap items-center justify-between gap-2 text-left"
                onClick={() => setOpen(open === d.id ? null : d.id)}
                aria-expanded={open === d.id}
              >
                <span>
                  <strong>{d.name}</strong>{" "}
                  <span className="text-xs text-muted-foreground">
                    {d.college}
                    {d.starts_at ? ` · ${dateOnly(d.starts_at)}` : ""}
                  </span>
                </span>
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  {d.registered} registered · {d.selected} selected
                  <Badge variant={d.status === "closed" ? "muted" : "default"}>
                    {DRIVE_STATUS_TEXT[d.status] ?? d.status}
                  </Badge>
                </span>
              </button>
              {open === d.id && <DriveDetail id={d.id} canManage={canManage} />}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

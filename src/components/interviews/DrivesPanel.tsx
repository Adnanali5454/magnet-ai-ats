import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { Field } from "@/components/ats/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { app } from "@/lib/app-api";
import type { DriveBoard, DriveRow, InterviewerRow } from "@/lib/interviews-types";
import { fmtTime } from "./bits";

/** Walk-in drives: create one (bulk slots, token queue, QR link), register walk-ins, and run the board (call the next person). */
export function DrivesPanel({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: "",
    location: "",
    starts_at: "",
    ends_at: "",
    slot_minutes: 15,
    capacity_per_slot: 2,
  });
  const [link, setLink] = useState<string | null>(null);
  const drives = useQuery({
    queryKey: ["drives"],
    queryFn: () => app<{ items: DriveRow[] }>("/interview-drives"),
  });
  const create = useMutation({
    mutationFn: () =>
      app<{ checkin_link: string; slots: number }>("/interview-drives", {
        method: "POST",
        body: {
          ...form,
          starts_at: new Date(form.starts_at).toISOString(),
          ends_at: new Date(form.ends_at).toISOString(),
        },
      }),
    onSuccess: (r) => {
      setLink(r.checkin_link);
      qc.invalidateQueries({ queryKey: ["drives"] });
      toast(`Drive created with ${r.slots} slots`);
    },
    onError: toastError,
  });
  return (
    <div className="space-y-6" data-testid="drives-panel">
      {canManage && (
        <section className="surface-card p-4">
          <h2 className="mb-3 font-display text-base font-semibold">New walk-in drive</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name">
              <Input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="Campus open day"
              />
            </Field>
            <Field label="Where">
              <Input
                value={form.location}
                onChange={(e) => setForm({ ...form, location: e.target.value })}
              />
            </Field>
            <Field label="Starts">
              <Input
                type="datetime-local"
                value={form.starts_at}
                onChange={(e) => setForm({ ...form, starts_at: e.target.value })}
              />
            </Field>
            <Field label="Ends">
              <Input
                type="datetime-local"
                value={form.ends_at}
                onChange={(e) => setForm({ ...form, ends_at: e.target.value })}
              />
            </Field>
            <Field label="Minutes per slot">
              <Input
                type="number"
                min={5}
                value={form.slot_minutes}
                onChange={(e) => setForm({ ...form, slot_minutes: Number(e.target.value) || 15 })}
              />
            </Field>
            <Field label="People per slot">
              <Input
                type="number"
                min={1}
                value={form.capacity_per_slot}
                onChange={(e) =>
                  setForm({ ...form, capacity_per_slot: Number(e.target.value) || 1 })
                }
              />
            </Field>
          </div>
          <Button
            className="mt-3"
            disabled={!form.name || !form.starts_at || !form.ends_at || create.isPending}
            onClick={() => create.mutate()}
          >
            Create drive
          </Button>
          {link && (
            <p className="mt-3 rounded-lg bg-accent/50 p-3 text-sm" role="status">
              Print this check-in link as a QR code now. It is shown once:{" "}
              <code className="break-all">{link}</code>
            </p>
          )}
        </section>
      )}
      <section>
        <h2 className="mb-2 font-display text-base font-semibold">Drives</h2>
        {(drives.data?.items ?? []).length === 0 && (
          <p className="text-sm text-muted-foreground">No drives yet.</p>
        )}
        <ul className="space-y-2">
          {(drives.data?.items ?? []).map((d) => (
            <li key={d.id} className="surface-card p-3">
              <button
                className="flex w-full items-center justify-between text-left"
                onClick={() => setOpen(open === d.id ? null : d.id)}
                aria-expanded={open === d.id}
              >
                <span>
                  <strong>{d.name}</strong>{" "}
                  <span className="text-xs text-muted-foreground">
                    {fmtTime(d.starts_at)} · {d.status}
                  </span>
                </span>
                <span className="text-xs text-muted-foreground">
                  {d.checked_in} checked in of {d.registered}
                </span>
              </button>
              {open === d.id && <Board id={d.id} canManage={canManage} />}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function Board({ id, canManage }: { id: string; canManage: boolean }) {
  const qc = useQueryClient();
  const board = useQuery({
    queryKey: ["drive", id],
    queryFn: () => app<DriveBoard>(`/interview-drives/${id}`),
    refetchInterval: 8000,
  });
  const people = useQuery({
    queryKey: ["interviewers"],
    queryFn: () => app<{ items: InterviewerRow[] }>("/interviewers"),
  });
  const [who, setWho] = useState<string[]>([]);
  const [appId, setAppId] = useState("");
  const call = useMutation({
    mutationFn: () =>
      app<{ message?: string; called: unknown }>(`/interview-drives/${id}/call-next`, {
        method: "POST",
        body: { user_ids: who },
      }),
    onSuccess: (r) => {
      toast(r.message ?? "Called the next person");
      qc.invalidateQueries({ queryKey: ["drive", id] });
    },
    onError: toastError,
  });
  const reg = useMutation({
    mutationFn: () =>
      app(`/interview-drives/${id}/walk-ins`, { method: "POST", body: { application_id: appId } }),
    onSuccess: () => {
      toast("Registered");
      setAppId("");
      qc.invalidateQueries({ queryKey: ["drive", id] });
    },
    onError: toastError,
  });
  const b = board.data;
  if (!b) return <p className="mt-3 text-sm text-muted-foreground">Loading the board...</p>;
  return (
    <div className="mt-3 space-y-3 text-sm" data-testid="drive-board">
      <p className="flex flex-wrap gap-4">
        <span>Registered {b.counts.registered}</span>
        <span>Checked in {b.counts.checked_in}</span>
        <span>Waiting {b.counts.waiting}</span>
        <span>Done {b.counts.done}</span>
      </p>
      {canManage && (
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Interviewers for the next person" className="min-w-48">
            <select
              multiple
              className="h-24 w-full rounded-lg border border-input bg-card p-1 text-sm"
              value={who}
              onChange={(e) => setWho([...e.target.selectedOptions].map((o) => o.value))}
            >
              {(people.data?.items ?? []).map((p) => (
                <option key={p.user_id} value={p.user_id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
          <Button disabled={!who.length || call.isPending} onClick={() => call.mutate()}>
            Call next
          </Button>
          <Field label="Add by application id" className="min-w-56">
            <Input
              value={appId}
              onChange={(e) => setAppId(e.target.value)}
              placeholder="Application id"
            />
          </Field>
          <Button variant="outline" disabled={!appId || reg.isPending} onClick={() => reg.mutate()}>
            Register walk-in
          </Button>
        </div>
      )}
      <ol className="divide-y rounded-lg border">
        {b.queue.map((q) => (
          <li key={q.interview_id} className="flex items-center justify-between gap-2 px-3 py-2">
            <span>
              <strong>#{q.token}</strong> {q.name}
            </span>
            <span className="text-xs text-muted-foreground">
              {q.called ? "called" : q.checked_in_at ? "waiting" : "not here yet"} · {q.status}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

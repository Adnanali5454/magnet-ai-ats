import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { app, appPage } from "@/lib/app-api";
import type { JobDetail, StaffUser } from "@/lib/ats-types";
import { Avatar, Field, Select } from "../ui";
import { toast, toastError } from "../toast";

type Role = "recruiter" | "hiring_manager" | "panel" | "coordinator" | "agency";

export function TeamTab({ job, canEdit }: { job: JobDetail; canEdit: boolean }) {
  const qc = useQueryClient();
  const users = useQuery({
    queryKey: ["staff"],
    queryFn: () => appPage<StaffUser>("/users?limit=100"),
    staleTime: 300_000,
  });
  const staff = users.data?.data.filter((u) => u.active) ?? [];
  const of = (r: Role) => job.hiring_team.filter((t) => t.role === r).map((t) => t.user_id);
  const [recruiter, setRecruiter] = useState(of("recruiter")[0] ?? "");
  const [manager, setManager] = useState(of("hiring_manager")[0] ?? "");
  const [panel, setPanel] = useState<string[]>(of("panel"));
  const [agency, setAgency] = useState<string[]>(of("agency"));
  useEffect(() => {
    setRecruiter(of("recruiter")[0] ?? "");
    setManager(of("hiring_manager")[0] ?? "");
    setPanel(of("panel"));
    setAgency(of("agency"));
  }, [job.hiring_team]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: () => {
      const members = [
        ...(recruiter ? [{ user_id: recruiter, role: "recruiter" }] : []),
        ...(manager ? [{ user_id: manager, role: "hiring_manager" }] : []),
        ...panel.map((u) => ({ user_id: u, role: "panel" })),
        ...agency.map((u) => ({ user_id: u, role: "agency" })),
      ];
      return app(`/jobs/${job.id}/team`, { method: "PUT", body: { members } });
    },
    onSuccess: () => {
      toast("Team saved");
      qc.invalidateQueries({ queryKey: ["job", job.id] });
      qc.invalidateQueries({ queryKey: ["jobs"] });
    },
    onError: toastError,
  });
  const toggle = (set: React.Dispatch<React.SetStateAction<string[]>>, id: string) =>
    set((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]));
  const people = (roles: string[]) => staff.filter((u) => u.roles.some((r) => roles.includes(r)));
  return (
    <section className="surface-card space-y-5 p-5">
      <h2 className="text-lg">Hiring team</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Recruiter">
          <Select
            value={recruiter}
            onChange={(e) => setRecruiter(e.target.value)}
            disabled={!canEdit}
          >
            <option value="">Nobody yet</option>
            {staff.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Hiring manager" hint="Sees this job and its candidates.">
          <Select value={manager} onChange={(e) => setManager(e.target.value)} disabled={!canEdit}>
            <option value="">Nobody yet</option>
            {staff.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <fieldset>
        <legend className="mb-2 text-sm font-semibold">Interview panel</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {people(["interviewer", "hiring_manager", "recruiter", "magnet_admin"]).map((u) => (
            <label
              key={u.id}
              className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm"
            >
              <input
                type="checkbox"
                checked={panel.includes(u.id)}
                disabled={!canEdit}
                onChange={() => toggle(setPanel, u.id)}
                className="size-4 accent-[var(--primary)]"
              />
              <Avatar name={u.name} className="size-6 text-[10px]" /> {u.name}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-1 text-sm font-semibold">Shared with agencies</legend>
        <p className="mb-2 text-xs text-muted-foreground">
          An agency only sees this job and the candidates it submits itself.
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          {people(["agency"]).length === 0 && (
            <p className="text-sm text-muted-foreground">No agency users yet.</p>
          )}
          {people(["agency"]).map((u) => (
            <label
              key={u.id}
              className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm"
            >
              <input
                type="checkbox"
                checked={agency.includes(u.id)}
                disabled={!canEdit}
                onChange={() => toggle(setAgency, u.id)}
                className="size-4 accent-[var(--primary)]"
              />
              {u.name}
            </label>
          ))}
        </div>
      </fieldset>
      {canEdit && (
        <Button onClick={() => save.mutate()} disabled={save.isPending}>
          {save.isPending ? "Saving..." : "Save team"}
        </Button>
      )}
    </section>
  );
}

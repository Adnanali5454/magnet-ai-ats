import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { Field, Select } from "@/components/ats/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { app } from "@/lib/app-api";
import type { Availability, InterviewerRow } from "@/lib/interviews-types";

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
type Day = (typeof DAYS)[number];
const LABEL: Record<Day, string> = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

/** Your working hours, buffers, load limits and which calendar Magnet reads. Coordinators see everyone's load below. */
export function AvailabilityPanel({ canSeeTeam }: { canSeeTeam: boolean }) {
  const qc = useQueryClient();
  const mine = useQuery({
    queryKey: ["availability"],
    queryFn: () => app<Availability>("/interviewers/me/availability"),
  });
  const team = useQuery({
    queryKey: ["interviewers"],
    queryFn: () => app<{ items: InterviewerRow[] }>("/interviewers"),
    enabled: canSeeTeam,
  });
  const [f, setF] = useState<Availability | null>(null);
  useEffect(() => {
    if (mine.data) setF(mine.data);
  }, [mine.data]);
  const save = useMutation({
    mutationFn: () => {
      const { user_id: _u, name: _n, configured: _c, ...rest } = f!;
      void _u;
      void _n;
      void _c;
      return app("/interviewers/me/availability", { method: "PUT", body: rest });
    },
    onSuccess: () => {
      toast("Saved");
      qc.invalidateQueries({ queryKey: ["availability"] });
      qc.invalidateQueries({ queryKey: ["interviewers"] });
    },
    onError: toastError,
  });
  if (!f) return <p className="text-sm text-muted-foreground">Loading...</p>;
  const hours = f.working_hours as Partial<Record<Day, [string, string][]>>;
  const setDay = (d: Day, i: 0 | 1, v: string, on = true) => {
    const cur = hours[d]?.[0] ?? ["10:00", "18:00"];
    const next = { ...hours };
    if (!on) delete next[d];
    else next[d] = [i === 0 ? [v, cur[1]] : [cur[0], v]] as [string, string][];
    setF({ ...f, working_hours: next as Availability["working_hours"] });
  };
  return (
    <div className="space-y-6" data-testid="availability-panel">
      <section className="surface-card p-4">
        <h2 className="mb-1 font-display text-base font-semibold">My interview hours</h2>
        <p className="mb-3 text-sm text-muted-foreground">
          Candidates are only offered times inside these hours, with room around your other
          meetings.
        </p>
        <ul className="space-y-2">
          {DAYS.map((d) => {
            const on = !!hours[d]?.length;
            return (
              <li key={d} className="flex flex-wrap items-center gap-2 text-sm">
                <label className="flex w-32 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={(e) => setDay(d, 0, hours[d]?.[0]?.[0] ?? "10:00", e.target.checked)}
                  />
                  {LABEL[d]}
                </label>
                {on && (
                  <>
                    <Input
                      type="time"
                      className="w-32"
                      aria-label={`${LABEL[d]} from`}
                      value={hours[d]![0][0].padStart(5, "0")}
                      onChange={(e) => setDay(d, 0, e.target.value)}
                    />
                    <span>to</span>
                    <Input
                      type="time"
                      className="w-32"
                      aria-label={`${LABEL[d]} to`}
                      value={hours[d]![0][1].padStart(5, "0")}
                      onChange={(e) => setDay(d, 1, e.target.value)}
                    />
                  </>
                )}
              </li>
            );
          })}
        </ul>
        <div className="mt-4 grid gap-3 sm:grid-cols-4">
          <Field label="Gap before (min)">
            <Input
              type="number"
              min={0}
              value={f.buffer_before_min}
              onChange={(e) => setF({ ...f, buffer_before_min: Number(e.target.value) || 0 })}
            />
          </Field>
          <Field label="Gap after (min)">
            <Input
              type="number"
              min={0}
              value={f.buffer_after_min}
              onChange={(e) => setF({ ...f, buffer_after_min: Number(e.target.value) || 0 })}
            />
          </Field>
          <Field label="Most per day">
            <Input
              type="number"
              min={1}
              value={f.max_per_day}
              onChange={(e) => setF({ ...f, max_per_day: Number(e.target.value) || 1 })}
            />
          </Field>
          <Field label="Most per week">
            <Input
              type="number"
              min={1}
              value={f.max_per_week}
              onChange={(e) => setF({ ...f, max_per_week: Number(e.target.value) || 1 })}
            />
          </Field>
          <Field label="Calendar to read">
            <Select
              value={f.calendar_provider}
              onChange={(e) =>
                setF({
                  ...f,
                  calendar_provider: e.target.value as Availability["calendar_provider"],
                })
              }
            >
              <option value="none">None (hours only)</option>
              <option value="microsoft">Microsoft 365</option>
              <option value="google">Google Workspace</option>
            </Select>
          </Field>
          <Field label="Calendar e-mail">
            <Input
              type="email"
              value={f.calendar_email ?? ""}
              onChange={(e) => setF({ ...f, calendar_email: e.target.value || null })}
            />
          </Field>
        </div>
        <Button className="mt-4" disabled={save.isPending} onClick={() => save.mutate()}>
          Save my hours
        </Button>
      </section>
      {canSeeTeam && (
        <section>
          <h2 className="mb-2 font-display text-base font-semibold">Panel load this week</h2>
          <ul className="divide-y rounded-xl border bg-card text-sm">
            {(team.data?.items ?? []).map((p) => (
              <li key={p.user_id} className="flex items-center justify-between px-4 py-2">
                <span>{p.name}</span>
                <span className="text-xs text-muted-foreground">
                  {p.interviews_this_week} of {p.max_per_week} · calendar{" "}
                  {p.calendar_provider === "none" ? "not linked" : p.calendar_provider}
                  {!p.configured && " · default hours"}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/* eslint-disable @typescript-eslint/no-explicit-any */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { app } from "@/lib/app-api";

const Stat = ({ label, value }: { label: string; value: string | number }) => (
  <div className="rounded-xl border border-border bg-card p-4">
    <p className="text-2xl font-bold">{value}</p>
    <p className="text-sm text-muted-foreground">{label}</p>
  </div>
);

export function InsightsTab({ formId }: { formId: string }) {
  const [days, setDays] = useState(30);
  const q = useQuery({
    queryKey: ["forms", formId, "analytics", days],
    queryFn: () => app<any>(`/forms/${formId}/analytics?days=${days}`),
  });
  if (q.isPending) return <p>Loading</p>;
  if (q.isError) return <p role="alert">{(q.error as Error).message}</p>;
  const d = q.data;
  const pct = (n: number | null) => (n === null ? "-" : `${n}%`);
  const max = Math.max(1, ...d.questions.map((x: any) => x.reached));
  return (
    <div className="space-y-6">
      <select
        aria-label="Period"
        className="h-9 rounded-lg border border-border bg-card px-2 text-sm"
        value={days}
        onChange={(e) => setDays(Number(e.target.value))}
      >
        <option value={7}>Last 7 days</option>
        <option value={30}>Last 30 days</option>
        <option value={90}>Last 90 days</option>
      </select>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Views" value={d.views} />
        <Stat label="Started" value={d.starts} />
        <Stat label="Finished" value={d.completed} />
        <Stat label="Completion" value={pct(d.completion_rate)} />
        <Stat
          label="Average time"
          value={d.avg_duration_sec === null ? "-" : `${d.avg_duration_sec}s`}
        />
      </div>
      <section className="rounded-xl border border-border bg-card p-4">
        <h2 className="mb-3 text-lg font-semibold">Where people stop</h2>
        <ol className="space-y-2">
          {d.questions.map((x: any, i: number) => (
            <li key={x.id} className="text-sm">
              <div className="flex justify-between gap-3">
                <span>
                  {i + 1}. {x.title}
                </span>
                <span className="text-muted-foreground">
                  {x.reached} reached · {x.dropped} stopped here ({pct(x.drop_rate)})
                </span>
              </div>
              <div
                className="mt-1 h-2 rounded bg-muted"
                role="img"
                aria-label={`${x.reached} reached`}
              >
                <div
                  className="h-2 rounded bg-primary"
                  style={{ width: `${(x.reached / max) * 100}%` }}
                />
              </div>
            </li>
          ))}
        </ol>
      </section>
      <div className="grid gap-4 md:grid-cols-3">
        <Table title="Devices" rows={d.devices} />
        <Table title="Sources" rows={d.sources} />
        <section className="rounded-xl border border-border bg-card p-4 text-sm">
          <h2 className="mb-2 text-lg font-semibold">A/B</h2>
          {d.variants.map((v: any) => (
            <p key={v.variant}>
              Version {v.variant}: {v.starts} started, {v.completed} finished (
              {pct(v.completion_rate)})
            </p>
          ))}
          <p className="mt-2 text-muted-foreground">
            {d.ab.leader ? `Version ${d.ab.leader} is ahead. ` : ""}
            {d.ab.note}
          </p>
        </section>
      </div>
    </div>
  );
}
function Table({ title, rows }: { title: string; rows: any[] }) {
  return (
    <section className="rounded-xl border border-border bg-card p-4 text-sm">
      <h2 className="mb-2 text-lg font-semibold">{title}</h2>
      {rows.length ? (
        rows.map((r) => (
          <p key={r.key}>
            {r.key}: {r.starts} started, {r.completed} finished
            {r.rate !== null ? ` (${r.rate}%)` : ""}
          </p>
        ))
      ) : (
        <p className="text-muted-foreground">Nothing yet.</p>
      )}
    </section>
  );
}

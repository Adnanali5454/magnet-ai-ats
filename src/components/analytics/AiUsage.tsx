import { useQuery } from "@tanstack/react-query";
import { Download, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { toastError } from "@/components/ats/toast";
import { Select } from "@/components/ats/ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { app, qs } from "@/lib/app-api";
import { cn } from "@/lib/utils";

interface Usage {
  range: { from: string; to: string };
  totals: {
    calls: number;
    cost_usd: number;
    input_tokens: number;
    output_tokens: number;
    cache_hit_rate: number;
    errors: number;
    avg_latency_ms: number;
    p95_latency_ms: number;
  };
  by_task: {
    task: string;
    calls: number;
    cost_usd: number;
    input_tokens: number;
    output_tokens: number;
    cache_hit_rate: number;
    avg_latency_ms: number;
  }[];
  by_day: { day: string; calls: number; cost_usd: number }[];
  by_user: { user_id: string | null; name: string; calls: number; cost_usd: number }[];
  by_job: { job_id: string; title: string; calls: number; cost_usd: number }[];
  top_calls: {
    id: string;
    at: string;
    task: string;
    model: string;
    cost_usd: number;
    input_tokens: number;
    output_tokens: number;
    latency_ms: number;
    cache_hit: boolean;
    status: string;
    who: string;
  }[];
  budget: {
    month: string;
    cap_usd: number;
    spent_usd: number;
    percent: number;
    level: "ok" | "warning" | "exceeded";
    alerts_sent: Record<"80" | "100", boolean>;
    note: string;
  };
}

const TASKS: Record<string, string> = {
  parse_resume: "Read a resume",
  score_match: "Score a match",
  summarise: "Summarise",
  write_message: "Write a message",
  jd_write: "Write a job description",
  chat: "Ask Magnet",
  embed: "Search index",
  transcribe: "Transcribe audio",
};
const usd = (n: number) => (n >= 1 ? `$${n.toFixed(2)}` : `$${n.toFixed(4)}`);
const num = (n: number) => new Intl.NumberFormat("en-IN").format(n);
const dayStr = (d: Date) => d.toISOString().slice(0, 10);

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="surface-card p-4">
      <p className="text-xs font-semibold text-muted-foreground">{label}</p>
      <p className="mt-1 font-display text-2xl font-bold tabular-nums">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function Budget({ b }: { b: Usage["budget"] }) {
  const pct = Math.min(100, b.percent);
  return (
    <section className="surface-card p-4" aria-label="Monthly budget">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-bold">Budget for {b.month}</h2>
        {b.level === "exceeded" && <Badge variant="pole">Cap reached: AI calls are paused</Badge>}
        {b.level === "warning" && <Badge variant="warning">80% used</Badge>}
        {b.cap_usd > 0 && b.level === "ok" && <Badge variant="success">On track</Badge>}
        <span className="ml-auto text-sm tabular-nums">
          {usd(b.spent_usd)} of {b.cap_usd > 0 ? usd(b.cap_usd) : "no cap"}
          {b.cap_usd > 0 ? ` (${b.percent}%)` : ""}
        </span>
      </div>
      {b.cap_usd > 0 && (
        <div
          className="relative mt-3 h-3 rounded-full bg-muted"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(pct)}
          aria-label="Budget used"
        >
          <div
            className={cn(
              "h-3 rounded-full",
              b.level === "exceeded"
                ? "bg-pole"
                : b.level === "warning"
                  ? "bg-warning"
                  : "bg-primary",
            )}
            style={{ width: `${pct}%` }}
          />
          <span
            className="absolute -top-1 bottom-[-4px] w-px bg-foreground/50"
            style={{ left: "80%" }}
            title="Alert at 80%"
          />
        </div>
      )}
      <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
        {b.level !== "ok" && <TriangleAlert className="size-3.5" aria-hidden="true" />}
        {b.note} Alert at 80%: {b.alerts_sent["80"] ? "sent" : "not yet"}. Alert at 100%:{" "}
        {b.alerts_sent["100"] ? "sent" : "not yet"}.
      </p>
    </section>
  );
}

function DayChart({ days }: { days: Usage["by_day"] }) {
  const max = Math.max(0.0001, ...days.map((d) => d.cost_usd));
  return (
    <figure className="surface-card flex flex-col p-4">
      <figcaption className="mb-3 text-base font-bold">Cost per day</figcaption>
      {days.length === 0 ? (
        <p className="text-sm text-muted-foreground">No AI calls in this time.</p>
      ) : (
        <>
          <div
            className="flex h-36 items-end gap-1"
            role="img"
            aria-label={`Cost per day, highest ${usd(max)}`}
          >
            {days.map((d) => (
              <div
                key={d.day}
                className="group relative flex h-full flex-1 items-end"
                title={`${d.day}: ${usd(d.cost_usd)}, ${d.calls} calls`}
              >
                <div
                  className="w-full rounded-t bg-primary/80 group-hover:bg-primary"
                  style={{ height: `${Math.max(2, (d.cost_usd / max) * 100)}%` }}
                />
              </div>
            ))}
          </div>
          <div className="mt-1 flex justify-between text-xs text-muted-foreground">
            <span>{days[0].day}</span>
            <span>{days[days.length - 1].day}</span>
          </div>
        </>
      )}
    </figure>
  );
}

function Rows({
  title,
  rows,
}: {
  title: string;
  rows: { key: string; name: string; calls: number; cost: number; extra?: string }[];
}) {
  const max = Math.max(0.0001, ...rows.map((r) => r.cost));
  return (
    <section className="surface-card p-4">
      <h2 className="mb-3 text-base font-bold">{title}</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing yet.</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <li key={r.key} className="text-sm">
              <div className="flex items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate font-semibold">{r.name}</span>
                <span className="tabular-nums">{usd(r.cost)}</span>
                <span className="w-20 text-right text-xs text-muted-foreground tabular-nums">
                  {num(r.calls)} calls
                </span>
              </div>
              <div className="mt-1 h-1.5 rounded-full bg-muted">
                <div
                  className="h-1.5 rounded-full bg-primary"
                  style={{ width: `${Math.max(1, (r.cost / max) * 100)}%` }}
                />
              </div>
              {r.extra && <p className="mt-0.5 text-xs text-muted-foreground">{r.extra}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function AiUsage() {
  const [days, setDays] = useState("30");
  const [task, setTask] = useState("");
  const from = dayStr(new Date(Date.now() - (Number(days) - 1) * 86_400_000));
  const q = useQuery({
    queryKey: ["ai-usage", from, task],
    queryFn: () => app<Usage>(`/ai-usage/summary${qs({ from, task })}`),
  });
  const exportCsv = async () => {
    try {
      const r = await app<{ filename: string; csv: string }>(
        `/ai-usage/export${qs({ from, task })}`,
      );
      const url = URL.createObjectURL(new Blob([r.csv], { type: "text/csv" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = r.filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toastError(e);
    }
  };
  if (q.isPending)
    return (
      <div className="space-y-4">
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  if (q.isError)
    return (
      <p className="surface-card p-6 text-sm" role="alert">
        {(q.error as Error).message}
      </p>
    );
  const u = q.data;
  return (
    <div className="min-w-0 max-w-full space-y-5 [&>*]:min-w-0">
      <div className="flex flex-wrap items-center gap-3">
        <Select
          value={days}
          onChange={(e) => setDays(e.target.value)}
          className="w-40"
          aria-label="Time range"
        >
          <option value="7">Last 7 days</option>
          <option value="30">Last 30 days</option>
          <option value="90">Last 90 days</option>
        </Select>
        <Select
          value={task}
          onChange={(e) => setTask(e.target.value)}
          className="w-52"
          aria-label="Task"
        >
          <option value="">All tasks</option>
          {Object.entries(TASKS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
        <Button variant="outline" className="ml-auto" onClick={exportCsv}>
          <Download /> Export CSV
        </Button>
      </div>
      <Budget b={u.budget} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 xl:grid-cols-6">
        <Tile label="Cost" value={usd(u.totals.cost_usd)} hint={`${num(u.totals.calls)} calls`} />
        <Tile label="Tokens in" value={num(u.totals.input_tokens)} />
        <Tile label="Tokens out" value={num(u.totals.output_tokens)} />
        <Tile
          label="Answered from cache"
          value={`${Math.round(u.totals.cache_hit_rate * 100)}%`}
          hint="Free and instant"
        />
        <Tile
          label="Typical wait"
          value={`${(u.totals.avg_latency_ms / 1000).toFixed(1)} s`}
          hint={`Slowest 5%: ${(u.totals.p95_latency_ms / 1000).toFixed(1)} s`}
        />
        <Tile label="Failed calls" value={num(u.totals.errors)} />
      </div>
      <div className="grid min-w-0 gap-5 lg:grid-cols-2 [&>*]:min-w-0">
        <DayChart days={u.by_day} />
        <Rows
          title="Cost per task"
          rows={u.by_task.map((t) => ({
            key: t.task,
            name: TASKS[t.task] ?? t.task,
            calls: t.calls,
            cost: t.cost_usd,
            extra: `${Math.round(t.cache_hit_rate * 100)}% from cache · ${(t.avg_latency_ms / 1000).toFixed(1)} s · ${num(t.input_tokens + t.output_tokens)} tokens`,
          }))}
        />
        <Rows
          title="Cost per person"
          rows={u.by_user.map((r) => ({
            key: r.user_id ?? "system",
            name: r.name,
            calls: r.calls,
            cost: r.cost_usd,
          }))}
        />
        <Rows
          title="Cost per job"
          rows={u.by_job.map((r) => ({
            key: r.job_id,
            name: r.title,
            calls: r.calls,
            cost: r.cost_usd,
          }))}
        />
      </div>
      <section className="surface-card overflow-x-auto p-4">
        <h2 className="mb-3 text-base font-bold">Most expensive calls</h2>
        <p className="mb-2 text-xs text-muted-foreground">
          Only counts, never what was asked or answered.
        </p>
        <table className="w-full min-w-[40rem] text-left text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className="py-1.5 pr-3 font-semibold">When</th>
              <th className="pr-3 font-semibold">Task</th>
              <th className="pr-3 font-semibold">By</th>
              <th className="pr-3 font-semibold">Model</th>
              <th className="pr-3 text-right font-semibold">Tokens</th>
              <th className="pr-3 text-right font-semibold">Wait</th>
              <th className="text-right font-semibold">Cost</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {u.top_calls.map((c) => (
              <tr key={c.id}>
                <td className="py-1.5 pr-3 whitespace-nowrap">{new Date(c.at).toLocaleString()}</td>
                <td className="pr-3">{TASKS[c.task] ?? c.task}</td>
                <td className="pr-3">{c.who}</td>
                <td className="pr-3 text-muted-foreground">{c.model}</td>
                <td className="pr-3 text-right tabular-nums">
                  {num(c.input_tokens + c.output_tokens)}
                </td>
                <td className="pr-3 text-right tabular-nums">
                  {(c.latency_ms / 1000).toFixed(1)} s
                </td>
                <td className="text-right font-semibold tabular-nums">{usd(c.cost_usd)}</td>
              </tr>
            ))}
            {u.top_calls.length === 0 && (
              <tr>
                <td colSpan={7} className="py-4 text-center text-muted-foreground">
                  No AI calls in this time.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
    </div>
  );
}

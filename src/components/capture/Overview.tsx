import { useQuery } from "@tanstack/react-query";
import { ShieldCheck, ShieldAlert } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { app } from "@/lib/app-api";
import { CHANNEL_ICON_HINT, StatusChip, ago, ms, type Any, type ChannelSummary } from "./shared";

export default function Overview() {
  const q = useQuery({
    queryKey: ["capture", "dashboard"],
    queryFn: () => app<Any>("/capture/dashboard"),
    refetchInterval: 30_000,
  });
  if (q.isPending) return <Skeleton className="h-48 w-full" />;
  if (q.isError)
    return (
      <p role="alert" className="surface-card p-5 text-sm text-pole-text">
        Could not load the dashboard. Try again in a moment.
      </p>
    );
  const d = q.data;
  const g = d.lost_lead_guard;
  const lat = d.meta.latency;
  return (
    <div className="space-y-5">
      <section
        aria-label="Lost-lead guard"
        className={`surface-card flex flex-wrap items-center gap-3 p-4 ${g.ok ? "" : "border-pole"}`}
      >
        {g.ok ? (
          <ShieldCheck className="size-5 text-success-text" aria-hidden="true" />
        ) : (
          <ShieldAlert className="size-5 text-pole-text" aria-hidden="true" />
        )}
        <div className="min-w-0 flex-1">
          <div className="font-semibold">
            {g.ok
              ? "No lead is waiting or lost"
              : `${g.overdue} lead(s) waiting, ${g.dead} need a person`}
          </div>
          <div className="text-xs text-muted-foreground">
            Every lead is written down before anything else happens, and a guard retries any that
            stall. {g.overdue ? `The oldest has waited ${g.oldest_overdue_minutes} min.` : ""}
          </div>
        </div>
        <div className="text-xs text-muted-foreground">
          {d.drafts_waiting} drafted repl{d.drafts_waiting === 1 ? "y" : "ies"} waiting for you
        </div>
      </section>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {(d.channels as ChannelSummary[]).map((c) => (
          <li key={c.channel} className="surface-card flex flex-col gap-2 p-4">
            <div className="flex items-start justify-between gap-2">
              <span className="font-semibold">{c.label}</span>
              <StatusChip status={c.status} />
            </div>
            <p className="text-xs text-muted-foreground">{CHANNEL_ICON_HINT[c.channel]}</p>
            <p
              className={`text-sm ${c.status === "error" ? "text-pole-text" : c.status === "warning" ? "text-warning-text" : ""}`}
            >
              {c.message}
            </p>
            <dl className="mt-auto grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
              <dt className="text-muted-foreground">Last event</dt>
              <dd>{ago(c.last_event_at)}</dd>
              <dt className="text-muted-foreground">Last success</dt>
              <dd>{ago(c.last_success_at)}</dd>
              <dt className="text-muted-foreground">Saved in 24 h</dt>
              <dd>{c.counts_24h.done}</dd>
              <dt className="text-muted-foreground">Retrying / stuck</dt>
              <dd
                className={
                  c.counts_24h.failed + c.counts_24h.dead ? "font-semibold text-pole-text" : ""
                }
              >
                {c.counts_24h.failed} / {c.counts_24h.dead}
              </dd>
            </dl>
          </li>
        ))}
      </ul>
      <section aria-label="Meta lead speed" className="surface-card p-4 text-sm">
        <div className="mb-1 font-semibold">Meta lead to candidate (last 7 days)</div>
        {lat.samples === 0 ? (
          <p className="text-muted-foreground">No Meta leads yet.</p>
        ) : (
          <p>
            Median {ms(lat.p50_ms)}, slowest 1 in 20 {ms(lat.p95_ms)}, slowest {ms(lat.max_ms)}{" "}
            across {lat.samples} leads. Last backfill: {ago(d.meta.last_backfill_at)}.
          </p>
        )}
      </section>
    </div>
  );
}

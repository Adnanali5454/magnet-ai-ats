import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import type { FailedJobInfo, JobRunSummary, QueueOverview } from "@/server/queue/types";

export const Route = createFileRoute("/_app/settings_/jobs")({ component: JobsPage });

const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "Never";

function RunBadge({ run }: { run: JobRunSummary | null }) {
  if (!run) return <Badge variant="muted">No runs yet</Badge>;
  const v =
    run.status === "completed"
      ? "success"
      : run.status === "running" || run.status === "skipped"
        ? "muted"
        : "pole";
  return <Badge variant={v}>{run.status === "dead" ? "Gave up" : run.status}</Badge>;
}

function JobsPage() {
  const { data: session } = useSession();
  const qc = useQueryClient();
  const allowed = !!session?.user && can(session.user.roles, "settings.manage");
  const overview = useQuery({
    queryKey: ["queue", "overview"],
    queryFn: () => api<QueueOverview>("/queue/overview"),
    enabled: allowed,
    refetchInterval: 10_000,
  });
  const failed = useQuery({
    queryKey: ["queue", "failed"],
    queryFn: () => api<{ jobs: FailedJobInfo[] }>("/queue/failed"),
    enabled: allowed,
    refetchInterval: 15_000,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["queue"] });
  const runNow = useMutation({
    mutationFn: (name: string) => api("/queue/run-now", { method: "POST", body: { name } }),
    onSuccess: refresh,
  });
  const retry = useMutation({
    mutationFn: (j: FailedJobInfo) =>
      api("/queue/retry", { method: "POST", body: { queue: j.queue, id: j.id } }),
    onSuccess: refresh,
  });

  const o = overview.data;
  return (
    <>
      <PageHeader
        title="Background jobs"
        description="Work Magnet does in the background: scheduled jobs, what is waiting, and anything that failed."
        crumbs={[
          { label: "Home", to: "/" },
          { label: "Settings", to: "/settings" },
          { label: "Background jobs" },
        ]}
      />
      {!allowed ? (
        <p className="text-sm text-muted-foreground">Only a Magnet admin can see this page.</p>
      ) : (
        <div className="space-y-5">
          <section className="surface-card p-5">
            <h2 className="text-lg">Queue health</h2>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
              {o ? (
                <>
                  <Badge variant={o.workers.running > 0 ? "success" : "pole"}>
                    {o.workers.running > 0
                      ? `${o.workers.running} worker running`
                      : "No worker running"}
                  </Badge>
                  {o.alert.active && (
                    <Badge variant="pole">Backlog growing: {o.alert.queues.join(", ")}</Badge>
                  )}
                  <span className="text-muted-foreground">
                    Last heard from a worker: {when(o.workers.lastSeen)}
                  </span>
                </>
              ) : (
                "Checking..."
              )}
            </div>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-muted-foreground">
                  <tr>
                    <th className="py-1.5 pr-3">Queue</th>
                    <th className="pr-3">Waiting</th>
                    <th className="pr-3">Running</th>
                    <th className="pr-3">Failed</th>
                    <th>Gave up</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {o?.queues.map((q) => (
                    <tr key={q.name}>
                      <td className="py-1.5 pr-3 font-semibold">{q.name}</td>
                      <td className="pr-3">{q.waiting}</td>
                      <td className="pr-3">{q.active}</td>
                      <td className="pr-3">{q.failed}</td>
                      <td>{q.dead > 0 ? <Badge variant="pole">{q.dead}</Badge> : 0}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="surface-card p-5">
            <h2 className="text-lg">Scheduled jobs</h2>
            <p className="mt-1 text-sm text-muted-foreground">Times are India time (IST).</p>
            <ul className="mt-3 divide-y">
              {o?.schedules.map((s) => (
                <li key={s.name} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="font-semibold">
                      {s.label} <span className="font-normal text-muted-foreground">{s.human}</span>
                    </p>
                    <p className="text-sm text-muted-foreground">{s.description}</p>
                    <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <RunBadge run={s.lastRun} /> Last run: {when(s.lastRun?.startedAt ?? null)} -
                      Next run: {when(s.nextRun)}
                    </p>
                    {s.lastRun?.error && (
                      <p className="mt-1 text-xs text-pole-text">{s.lastRun.error}</p>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={runNow.isPending}
                    onClick={() => runNow.mutate(s.name)}
                  >
                    Run now
                  </Button>
                </li>
              ))}
            </ul>
          </section>

          <section className="surface-card p-5">
            <h2 className="text-lg">Failed jobs</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Jobs that used all their retries. Retry puts a fresh copy back on the queue.
            </p>
            {failed.data?.jobs.length === 0 && (
              <p className="mt-3 text-sm text-muted-foreground">Nothing has failed. Good.</p>
            )}
            <ul className="mt-3 divide-y">
              {failed.data?.jobs.map((j) => (
                <li
                  key={j.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
                >
                  <div className="min-w-0">
                    <p className="font-semibold">
                      {j.queue}{" "}
                      <span className="font-normal text-muted-foreground">{when(j.failedAt)}</span>
                    </p>
                    {j.error && <p className="text-pole-text">{j.error}</p>}
                    <p className="break-all text-xs text-muted-foreground">
                      {JSON.stringify(j.payloadSummary)}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={retry.isPending}
                    onClick={() => retry.mutate(j)}
                  >
                    Retry
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </>
  );
}

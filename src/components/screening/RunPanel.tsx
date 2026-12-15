import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { EyeOff, Gauge, Play, Square } from "lucide-react";
import { useEffect, useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { Select, when } from "@/components/ats/ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { app } from "@/lib/app-api";
import type { Estimate, RubricState, RunView } from "@/lib/screening-types";

const SCOPES = [
  ["new", "Applicants not scored yet"],
  ["stale", "Scores out of date after a rubric change"],
  ["all", "Everyone (unchanged scores are reused for free)"],
] as const;

const money = (n: number) => `$${n < 1 ? n.toFixed(3) : n.toFixed(2)}`;

function Progress({ run }: { run: RunView }) {
  return (
    <div className="space-y-1" data-testid="run-progress">
      <div
        className="h-3 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-valuenow={run.percent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Scoring progress"
      >
        <div className="h-full bg-primary transition-all" style={{ width: `${run.percent}%` }} />
      </div>
      <p className="text-sm">
        {run.done + run.failed + run.skipped} of {run.total} · scored {run.done} (reused{" "}
        {run.cached}) · failed {run.failed} · cost {money(run.cost_usd)}{" "}
        <Badge
          variant={
            run.status === "done" ? "success" : run.status === "running" ? "default" : "warning"
          }
        >
          {run.status.replace("_", " ")}
        </Badge>
      </p>
      {run.message && <p className="text-sm text-warning-text">{run.message}</p>}
    </div>
  );
}

/** Bulk scoring: estimate, confirm, live progress (server-sent events with a polling fallback), plus the per job switches. */
export function RunPanel({ jobId, canRun }: { jobId: string; canRun: boolean }) {
  const qc = useQueryClient();
  const [scope, setScope] = useState<(typeof SCOPES)[number][0]>("new");
  const [est, setEst] = useState<Estimate | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [live, setLive] = useState<RunView | null>(null);
  const rubric = useQuery({
    queryKey: ["rubric", jobId],
    queryFn: () => app<RubricState>(`/jobs/${jobId}/rubric`),
  });
  const runs = useQuery({
    queryKey: ["runs", jobId],
    queryFn: () => app<RunView[]>(`/jobs/${jobId}/scoring/runs`),
  });

  useEffect(() => {
    if (!runId) return;
    let closed = false;
    let es: EventSource | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    const apply = (r: RunView) => {
      if (closed) return;
      setLive(r);
      if (r.status !== "running") {
        void qc.invalidateQueries({ queryKey: ["runs", jobId] });
        void qc.invalidateQueries({ queryKey: ["shortlist", jobId] });
        void qc.invalidateQueries({ queryKey: ["application"] });
      }
    };
    const poll = () => {
      timer = setInterval(async () => {
        try {
          const r = await app<RunView>(`/scoring/runs/${runId}`);
          apply(r);
          if (r.status !== "running" && timer) clearInterval(timer);
        } catch {
          /* try again */
        }
      }, 1500);
    };
    if (typeof EventSource === "undefined") poll();
    else {
      es = new EventSource(`/api/screening/runs/${runId}/events`);
      es.addEventListener("progress", (e) => apply(JSON.parse((e as MessageEvent).data)));
      es.addEventListener("done", (e) => {
        apply(JSON.parse((e as MessageEvent).data));
        es?.close();
      });
      es.onerror = () => {
        es?.close();
        poll();
      };
    }
    return () => {
      closed = true;
      es?.close();
      if (timer) clearInterval(timer);
    };
  }, [runId, jobId, qc]);

  const estimate = useMutation({
    mutationFn: () =>
      app<Estimate>(`/jobs/${jobId}/scoring/estimate`, { method: "POST", body: { scope } }),
    onSuccess: setEst,
    onError: toastError,
  });
  const start = useMutation({
    mutationFn: () =>
      app<RunView>(`/jobs/${jobId}/scoring/runs`, {
        method: "POST",
        body: { scope, confirm: true, confirm_estimate_usd: est?.estimate_usd },
      }),
    onSuccess: (r) => {
      setRunId(r.id);
      setLive(r);
      setEst(null);
      toast("Scoring started");
    },
    onError: toastError,
  });
  const cancel = useMutation({
    mutationFn: () => app<RunView>(`/scoring/runs/${runId}/cancel`, { method: "POST", body: {} }),
    onSuccess: setLive,
    onError: toastError,
  });
  const setting = useMutation({
    mutationFn: (b: { blind_mode?: boolean; auto_score_new?: boolean }) =>
      app(`/jobs/${jobId}/screening-settings`, { method: "PUT", body: b }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["rubric", jobId] });
      void qc.invalidateQueries({ queryKey: ["shortlist", jobId] });
      void qc.invalidateQueries({ queryKey: ["pipeline"] });
      toast("Saved");
    },
    onError: toastError,
  });

  const r = rubric.data;
  const running = live?.status === "running";
  return (
    <div className="space-y-5">
      <section className="surface-card space-y-3 p-5" aria-label="Score applicants">
        <h2 className="flex items-center gap-2 text-base">
          <Gauge className="size-4 text-primary-text" /> Score applicants
        </h2>
        {!r?.active ? (
          <p className="text-sm text-muted-foreground">
            Approve a rubric first (Rubric tab). Scoring only uses a rubric a person approved.
          </p>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              Scores use rubric version {r.active.version}. You see the cost before anything runs.
              Scores never move, reject or hire anyone.
            </p>
            {canRun && (
              <div className="flex flex-wrap items-end gap-2">
                <label className="text-sm">
                  <span className="mb-1 block font-semibold">Who</span>
                  <Select
                    value={scope}
                    onChange={(e) => {
                      setScope(e.target.value as typeof scope);
                      setEst(null);
                    }}
                    className="w-80 max-w-full"
                  >
                    {SCOPES.map(([k, l]) => (
                      <option key={k} value={k}>
                        {l}
                      </option>
                    ))}
                  </Select>
                </label>
                <Button
                  variant="outline"
                  onClick={() => estimate.mutate()}
                  disabled={estimate.isPending || running}
                >
                  {estimate.isPending ? "Checking..." : "Estimate the cost"}
                </Button>
              </div>
            )}
          </>
        )}
        {est && (
          <div className="rounded-lg bg-accent/50 p-4 text-sm" data-testid="estimate">
            <p className="font-semibold">
              {est.applications === 0
                ? "Nothing to score for this choice."
                : `${est.to_score} to score${est.already_current ? `, ${est.already_current} already up to date` : ""}.`}
            </p>
            <p>
              {est.mock
                ? `Mock AI (no key set): free. A real model (${est.price_model}) would cost about ${money(est.estimate_usd)}.`
                : `Estimated cost about ${money(est.estimate_usd)} with ${est.model}. This month ${money(est.spent_usd_month)} of ${money(est.budget_usd_month)} used${est.remaining_usd != null ? `, ${money(est.remaining_usd)} left` : ""}.`}
            </p>
            {est.message && <p className="mt-1 text-warning-text">{est.message}</p>}
            <div className="mt-3 flex gap-2">
              <Button
                onClick={() => start.mutate()}
                disabled={start.isPending || est.applications === 0 || est.over_budget}
              >
                <Play /> Score {est.applications}{" "}
                {est.applications === 1 ? "application" : "applications"}
                {!est.mock && ` (about ${money(est.estimate_usd)})`}
              </Button>
              <Button variant="ghost" onClick={() => setEst(null)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
        {live && (
          <div className="space-y-2">
            <Progress run={live} />
            {running && canRun && (
              <Button variant="outline" size="sm" onClick={() => cancel.mutate()}>
                <Square /> Stop
              </Button>
            )}
          </div>
        )}
      </section>

      <section className="surface-card space-y-3 p-5" aria-label="Switches">
        <h2 className="text-base">Per job switches</h2>
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={!!r?.auto_score_new}
            disabled={!canRun || !r?.active || setting.isPending}
            onChange={(e) => setting.mutate({ auto_score_new: e.target.checked })}
          />
          <span>
            <span className="font-semibold">Score all new applicants</span>
            <span className="block text-muted-foreground">
              Off by default. When on, each new application is scored on arrival with the active
              rubric, inside your monthly AI budget.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={!!r?.blind_mode}
            disabled={!canRun || setting.isPending}
            onChange={(e) => setting.mutate({ blind_mode: e.target.checked })}
          />
          <span>
            <span className="flex items-center gap-1 font-semibold">
              <EyeOff className="size-4" /> Blind mode
            </span>
            <span className="block text-muted-foreground">
              Hides name, photo, gender cues, college, address and contact details in lists, the
              pipeline, Candidate 360 and the shortlist until a person un-blinds an application (the
              reason is saved in the audit log).
            </span>
          </span>
        </label>
      </section>

      <section className="surface-card p-5" aria-label="Recent runs">
        <h2 className="text-base">Recent runs</h2>
        <ul className="mt-2 space-y-1 text-sm">
          {(runs.data ?? []).map((x) => (
            <li key={x.id}>
              {when(x.started_at)} · {x.scope} · {x.done}/{x.total} scored, {x.cached} reused ·{" "}
              {money(x.cost_usd)} · {x.status.replace("_", " ")}
            </li>
          ))}
          {!runs.data?.length && <li className="text-muted-foreground">No runs yet.</li>}
        </ul>
      </section>
    </div>
  );
}

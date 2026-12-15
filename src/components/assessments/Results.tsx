/* eslint-disable @typescript-eslint/no-explicit-any */
/** Results board of one test: who finished, score, pass, answers waiting for a person, integrity signals (never a verdict). */
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { AlertTriangle } from "lucide-react";
import { useState } from "react";
import { when } from "@/components/ats/ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { app } from "@/lib/app-api";

const stat = (label: string, v: string | number | null) => (
  <div className="surface-card p-3">
    <p className="text-xs text-muted-foreground">{label}</p>
    <p className="text-xl font-bold">{v ?? "-"}</p>
  </div>
);

export function Results({ id }: { id: string }) {
  const nav = useNavigate();
  const r = useQuery({
    queryKey: ["assessments", id, "results"],
    queryFn: () => app<any>(`/assessments/${id}/results`),
    refetchInterval: 30_000,
  });
  const [sel, setSel] = useState<string[]>([]);
  const [cmp, setCmp] = useState<any>(null);
  if (r.isPending) return <Skeleton className="h-40" />;
  if (r.isError) return <p role="alert">{(r.error as Error).message}</p>;
  const s = r.data.summary;
  const rows: any[] = r.data.data;
  async function compare() {
    setCmp(
      await app("/assessment-attempts/compare", { method: "POST", body: { attempt_ids: sel } }),
    );
  }
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
        {stat("Invited", s.invited)}
        {stat("Started", s.started)}
        {stat("Finished", s.submitted)}
        {stat("Average", s.average_percent == null ? null : `${s.average_percent}%`)}
        {stat("Need a person", s.needing_review)}
        {stat("With signals", s.flagged)}
      </div>
      {s.needing_review > 0 && (
        <p role="status" className="rounded-lg border border-warning bg-warning/15 p-3 text-sm">
          {s.needing_review} attempt{s.needing_review === 1 ? " has" : "s have"} answers waiting for
          a person. AI suggestions are shown, but only your score counts.
        </p>
      )}
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={sel.length < 2 || sel.length > 4}
          onClick={compare}
        >
          Compare {sel.length > 1 ? sel.length : ""} selected
        </Button>
        <span className="text-xs text-muted-foreground">
          Tick 2 to 4 finished attempts to compare them.
        </span>
      </div>
      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <table className="w-full min-w-[40rem] text-left text-sm">
          <thead className="bg-muted/60 text-xs uppercase text-muted-foreground">
            <tr>
              <th scope="col" className="w-8 p-2">
                <span className="sr-only">Select</span>
              </th>
              <th scope="col" className="p-2">
                Candidate
              </th>
              <th scope="col" className="p-2">
                Status
              </th>
              <th scope="col" className="p-2">
                Score
              </th>
              <th scope="col" className="p-2">
                Time
              </th>
              <th scope="col" className="p-2">
                Signals
              </th>
              <th scope="col" className="p-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((d) => (
              <tr key={d.invite_id}>
                <td className="p-2">
                  {d.attempt_id && d.percent != null && (
                    <input
                      type="checkbox"
                      className="size-4"
                      aria-label={`Select ${d.candidate}`}
                      checked={sel.includes(d.attempt_id)}
                      onChange={(e) =>
                        setSel(
                          e.target.checked
                            ? [...sel, d.attempt_id]
                            : sel.filter((x) => x !== d.attempt_id),
                        )
                      }
                    />
                  )}
                </td>
                <td className="p-2 font-semibold">
                  {d.candidate} {d.blinded && <Badge variant="muted">blind</Badge>}
                </td>
                <td className="p-2">
                  <Badge
                    variant={
                      d.status === "submitted"
                        ? "success"
                        : d.status === "in_progress"
                          ? "warning"
                          : "muted"
                    }
                  >
                    {d.status.replace("_", " ")}
                  </Badge>
                  {d.submitted_at && (
                    <span className="ml-2 text-xs text-muted-foreground">
                      {when(d.submitted_at)}
                    </span>
                  )}
                </td>
                <td className="p-2">
                  {d.percent != null ? (
                    <span>
                      <strong>{Math.round(d.percent)}%</strong>{" "}
                      {d.passed === true ? (
                        <Badge variant="success">pass mark met</Badge>
                      ) : d.passed === false ? (
                        <Badge variant="muted">below pass mark</Badge>
                      ) : null}
                      {d.needs_review > 0 && (
                        <Badge variant="warning" className="ml-1">
                          {d.needs_review} to grade
                        </Badge>
                      )}
                    </span>
                  ) : (
                    "-"
                  )}
                </td>
                <td className="p-2">{d.minutes != null ? `${d.minutes} min` : "-"}</td>
                <td className="p-2">
                  {d.flags.length ? (
                    <span
                      className="inline-flex items-center gap-1 text-warning-text"
                      title={d.flags.map((f: any) => f.label).join(", ")}
                    >
                      <AlertTriangle className="size-4" aria-hidden="true" /> {d.flags.length}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">none</span>
                  )}
                </td>
                <td className="p-2 text-right">
                  {d.attempt_id && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        nav({
                          to: "/assessments/attempt/$attemptId",
                          params: { attemptId: d.attempt_id },
                        })
                      }
                    >
                      Review
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && (
          <p className="p-4 text-sm text-muted-foreground">Nobody has been invited yet.</p>
        )}
      </div>
      {cmp && (
        <section className="surface-card overflow-x-auto p-4" aria-label="Comparison">
          <h2 className="mb-2 text-base">Side by side</h2>
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                <th scope="col" className="p-1">
                  Question
                </th>
                {cmp.candidates.map((c: any) => (
                  <th scope="col" key={c.attempt_id} className="p-1">
                    <Link
                      to="/assessments/attempt/$attemptId"
                      params={{ attemptId: c.attempt_id }}
                      className="underline"
                    >
                      {c.name}
                    </Link>
                    <span className="block text-xs font-normal text-muted-foreground">
                      {c.percent == null ? "" : `${Math.round(c.percent)}%`}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {cmp.questions.map((q: any) => (
                <tr key={q.question_id} className="border-t border-border">
                  <td className="p-1">{q.title}</td>
                  {cmp.candidates.map((c: any) => (
                    <td key={c.attempt_id} className="p-1">
                      {c.scores[q.question_id] ?? "-"} / {q.max}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

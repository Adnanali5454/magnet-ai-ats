import { useQuery } from "@tanstack/react-query";
import { Scale } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { app } from "@/lib/app-api";

interface Dim {
  name: string;
  label: string;
  status: string;
  worst_ratio: number | null;
  groups: {
    value: string;
    label: string;
    n: number;
    passed: number;
    rate: number | null;
    ratio: number | null;
    flag: string;
  }[];
}
interface Report {
  applications: number;
  thresholds: { adverse_impact_ratio: number; min_group_size: number; pass_match: number };
  declared_data: string;
  ai_pass: Dim[];
  human_advance: Dim[];
  alert: boolean;
  note: string;
}

function Table({ title, dims, min }: { title: string; dims: Dim[]; min: number }) {
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-bold">{title}</h3>
      {dims.map((d) => (
        <div key={d.name} className="rounded-lg bg-muted/50 p-3">
          <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            {d.label}
            <Badge
              variant={d.status === "alert" ? "pole" : d.status === "ok" ? "success" : "muted"}
            >
              {d.status === "alert"
                ? "Gap to look at"
                : d.status === "ok"
                  ? "No gap"
                  : "Not enough data"}
            </Badge>
            {d.worst_ratio != null && (
              <span className="text-xs font-normal text-muted-foreground">
                lowest ratio {d.worst_ratio}
              </span>
            )}
          </p>
          <ul className="mt-1 space-y-0.5 text-sm">
            {d.groups.map((g) => (
              <li key={g.value} className="flex justify-between gap-3">
                <span>{g.label}</span>
                <span className="text-muted-foreground">
                  {g.flag === "small"
                    ? `Fewer than ${min} people (hidden, too few to compare)`
                    : `${g.passed} of ${g.n} · ${Math.round((g.rate ?? 0) * 100)}%${g.ratio != null ? ` · ratio ${g.ratio}` : ""}`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** Fairness monitor for one job (last 90 days). Report only. */
export function FairnessPanel({ jobId }: { jobId: string }) {
  const q = useQuery({
    queryKey: ["fairness", jobId],
    queryFn: () => app<Report>(`/screening/fairness?job_id=${jobId}&days=90`),
  });
  if (q.isPending) return <Skeleton className="h-48" />;
  if (q.isError)
    return (
      <p className="surface-card p-5 text-sm" role="alert">
        {(q.error as Error).message}
      </p>
    );
  const r = q.data;
  return (
    <section className="surface-card space-y-4 p-5" aria-label="Fairness">
      <h2 className="flex items-center gap-2 text-base">
        <Scale className="size-4 text-primary-text" /> Fairness check
      </h2>
      <p className="text-sm text-muted-foreground">
        Pass rates by college tier and by optional self-declared details (none are collected yet
        unless a form asks). These numbers are never used to score anyone. A ratio under{" "}
        {r.thresholds.adverse_impact_ratio} is flagged. Groups under {r.thresholds.min_group_size}{" "}
        people are not compared. Report only: Magnet does not block anything.
      </p>
      {r.alert && (
        <p className="rounded-lg bg-warning/15 p-3 text-sm" role="status">
          A gap crosses the threshold. Review the rubric and how people were shortlisted.
        </p>
      )}
      {r.applications === 0 ? (
        <p className="text-sm">{r.note}</p>
      ) : (
        <>
          <p className="text-sm">
            {r.applications} scored applications. Match of {r.thresholds.pass_match} or more counts
            as a pass for the AI view.
          </p>
          <Table title="Passed by the score" dims={r.ai_pass} min={r.thresholds.min_group_size} />
          <Table
            title="Advanced by a person"
            dims={r.human_advance}
            min={r.thresholds.min_group_size}
          />
        </>
      )}
    </section>
  );
}

import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { Columns3 } from "lucide-react";
import { statusVariant } from "@/components/ats/ui";
import { EmptyState } from "@/components/shell/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { app } from "@/lib/app-api";
import { labelOf } from "@/lib/ats";
import type { JobRow } from "@/lib/ats-types";

export const Route = createFileRoute("/_app/pipeline")({ component: PipelinePage });

function PipelinePage() {
  const jobs = useQuery({
    queryKey: ["jobs", "open-list"],
    queryFn: () => app<JobRow[]>("/jobs?status=open"),
  });
  const list = jobs.data ?? [];
  return (
    <>
      <PageHeader
        title="Pipeline"
        description="Pick a job to move candidates stage by stage, as a board or a table."
      />
      {jobs.isPending ? (
        <Skeleton className="h-32 w-full" />
      ) : list.length === 0 ? (
        <EmptyState
          icon={Columns3}
          title="No open jobs"
          feature="jobs"
          description="Publish a job and its pipeline shows up here."
        />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {list.map((j) => (
            <li key={j.id}>
              <Link
                to="/jobs/$jobId"
                params={{ jobId: j.id }}
                className="surface-card hover-lift block p-5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-display text-base font-bold">{j.title}</span>
                  <Badge variant={statusVariant(j.status)}>{labelOf(j.status)}</Badge>
                </div>
                <p className="mt-1 text-sm text-muted-foreground">{j.team ?? j.code}</p>
                <p className="mt-4 text-3xl font-bold">{j.applications_active}</p>
                <p className="text-xs text-muted-foreground">in the pipeline</p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

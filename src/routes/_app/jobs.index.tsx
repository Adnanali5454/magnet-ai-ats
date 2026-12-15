import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { Briefcase, Plus, Search } from "lucide-react";
import { useState } from "react";
import { NewJobDialog } from "@/components/ats/NewJobDialog";
import { Avatar, dateOnly, statusVariant } from "@/components/ats/ui";
import { EmptyState } from "@/components/shell/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { app, qs } from "@/lib/app-api";
import { labelOf } from "@/lib/ats";
import type { JobRow } from "@/lib/ats-types";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/jobs/")({ component: JobsPage });

const TABS = [
  ["", "All"],
  ["open", "Open"],
  ["draft", "Drafts"],
  ["on_hold", "On hold"],
  ["closed", "Closed"],
  ["archived", "Archived"],
  ["templates", "Templates"],
] as const;

function JobsPage() {
  const { data: session } = useSession();
  const [tab, setTab] = useState("");
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(false);
  const canManage = !!session?.user && can(session.user.roles, "jobs.manage");
  const jobs = useQuery({
    queryKey: ["jobs", tab, q],
    queryFn: () =>
      app<JobRow[]>(
        `/jobs${qs({ status: tab && tab !== "templates" ? tab : undefined, templates: tab === "templates" || undefined, q })}`,
      ),
  });
  const list = jobs.data ?? [];

  return (
    <>
      <PageHeader
        title="Jobs"
        description="Every role, from request to filled."
        actions={
          canManage && (
            <Button onClick={() => setCreating(true)}>
              <Plus /> New job
            </Button>
          )
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div
          role="tablist"
          aria-label="Job status"
          className="flex flex-wrap gap-1 rounded-xl bg-muted p-1"
        >
          {TABS.map(([k, label]) => (
            <button
              key={k}
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
              className={cn(
                "rounded-lg px-3 py-1.5 text-sm font-semibold",
                tab === k ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="relative min-w-48 flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-3 size-4 text-muted-foreground" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search jobs"
            className="pl-9"
            aria-label="Search jobs"
          />
        </div>
      </div>

      {jobs.isPending ? (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-20 w-full" />
          ))}
        </div>
      ) : jobs.isError ? (
        <p className="surface-card p-6 text-sm" role="alert">
          We could not load jobs. {(jobs.error as Error).message}
        </p>
      ) : list.length === 0 ? (
        <EmptyState
          icon={Briefcase}
          title={tab ? "No jobs here yet" : "No jobs yet"}
          feature="jobs"
          description={
            canManage
              ? "Create your first job, pick the hiring steps, and Magnet sets up the pipeline for you."
              : "Jobs you work on will show up here."
          }
          action={
            canManage ? (
              <Button onClick={() => setCreating(true)}>
                <Plus /> New job
              </Button>
            ) : undefined
          }
        />
      ) : (
        <ul className="space-y-3" data-testid="jobs-list">
          {list.map((j) => (
            <li key={j.id}>
              <Link
                to="/jobs/$jobId"
                params={{ jobId: j.id }}
                className="surface-card flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-4 hover:border-ring sm:px-5"
              >
                <div className="min-w-0 flex-1 basis-56">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-display text-base font-bold">{j.title}</span>
                    <Badge variant={statusVariant(j.status)}>{labelOf(j.status)}</Badge>
                  </div>
                  <p className="mt-0.5 truncate text-sm text-muted-foreground">
                    {j.code}
                    {j.team ? ` · ${j.team}` : ""}
                    {j.locations.length
                      ? ` · ${j.locations.join(", ")}`
                      : ` · ${labelOf(j.location_type)}`}
                    {` · ${labelOf(j.employment_type)}`}
                  </p>
                </div>
                <div className="text-center">
                  <div className="text-xl font-bold">{j.applications_active}</div>
                  <div className="text-xs text-muted-foreground">in pipeline</div>
                </div>
                <div className="flex min-w-36 items-center gap-2 text-sm">
                  {j.recruiter_name ? <Avatar name={j.recruiter_name} className="size-7" /> : null}
                  <div className="min-w-0">
                    <div className="truncate">{j.recruiter_name ?? "No recruiter yet"}</div>
                    <div className="truncate text-xs text-muted-foreground">
                      {j.target_date ? `Target ${dateOnly(j.target_date)}` : "No target date"}
                    </div>
                  </div>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {canManage && <NewJobDialog open={creating} onOpenChange={setCreating} />}
    </>
  );
}

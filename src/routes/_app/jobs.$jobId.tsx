import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  Copy,
  History,
  MoreHorizontal,
  Pause,
  Play,
  RotateCcw,
  Archive,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";
import { DetailsTab } from "@/components/ats/job/DetailsTab";
import { StagesTab } from "@/components/ats/job/StagesTab";
import { TeamTab } from "@/components/ats/job/TeamTab";
import { ScreeningTab } from "@/components/screening/ScreeningTab";
import { ShortlistTab } from "@/components/screening/ShortlistTab";
import { SourcesTab } from "@/components/careers/admin/SourcesTab";
import { PipelineTab } from "@/components/ats/pipeline/PipelineTab";
import { JobHiringTab } from "@/components/verification/JobHiringTab";
import { toast, toastError } from "@/components/ats/toast";
import { statusVariant } from "@/components/ats/ui";
import { RediscoverDialog } from "@/components/search/RediscoverDialog";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { app } from "@/lib/app-api";
import { labelOf } from "@/lib/ats";
import type { JobDetail } from "@/lib/ats-types";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/jobs/$jobId")({ component: JobPage });

const TABS = [
  ["pipeline", "Pipeline"],
  ["details", "Details"],
  ["stages", "Hiring steps"],
  ["team", "Team"],
  ["shortlist", "Shortlist"],
  ["screening", "Screening"],
  ["sources", "Sources and links"],
  ["hiring", "Offer and verification"],
] as const;

function JobPage() {
  const { jobId } = Route.useParams();
  const { data: session } = useSession();
  const roles = session?.user.roles ?? [];
  const canManage = can(roles, "jobs.manage");
  const canMove = can(roles, "pipeline.move");
  const canAdd =
    can(roles, "candidates.write") && !(roles.length === 1 && roles[0] === "agency" && false);
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("pipeline");
  const [rediscover, setRediscover] = useState(false);
  const qc = useQueryClient();
  const navigate = useNavigate();
  useEffect(() => {
    const open = () => canMove && setRediscover(true);
    window.addEventListener("magnet:rediscover", open);
    return () => window.removeEventListener("magnet:rediscover", open);
  }, [canMove]);
  const job = useQuery({
    queryKey: ["job", jobId],
    queryFn: () => app<JobDetail>(`/jobs/${jobId}`),
  });
  const act = useMutation({
    mutationFn: (action: string) =>
      app<JobDetail>(`/jobs/${jobId}/actions`, { method: "POST", body: { action } }),
    onSuccess: (_d, action) => {
      toast(
        action === "publish"
          ? "Job is open"
          : `Job ${labelOf(action)}d`.replace("Holdd", "put on hold"),
      );
      qc.invalidateQueries({ queryKey: ["job", jobId] });
      qc.invalidateQueries({ queryKey: ["jobs"] });
    },
    onError: toastError,
  });
  const clone = useMutation({
    mutationFn: (asTemplate: boolean) =>
      app<JobDetail>(`/jobs/${jobId}/clone`, { method: "POST", body: { as_template: asTemplate } }),
    onSuccess: (j, asTemplate) => {
      toast(asTemplate ? "Saved as a template" : "Copied as a draft");
      qc.invalidateQueries({ queryKey: ["jobs"] });
      if (!asTemplate) navigate({ to: "/jobs/$jobId", params: { jobId: j.id } });
    },
    onError: toastError,
  });

  if (job.isPending)
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-80" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  if (job.isError)
    return (
      <>
        <PageHeader
          title="Job"
          crumbs={[
            { label: "Home", to: "/" },
            { label: "Jobs", to: "/jobs" },
            { label: "Not found" },
          ]}
        />
        <p className="surface-card p-6 text-sm" role="alert">
          We could not open this job. It may not exist, or it is not shared with you.{" "}
          {(job.error as Error).message}
        </p>
      </>
    );
  const j = job.data;
  const next = {
    draft: "publish",
    on_hold: "publish",
    closed: "reopen",
    archived: "reopen",
    open: "hold",
  }[j.status] as string | undefined;

  return (
    <div className={cn("")}>
      <PageHeader
        title={j.title}
        description={`${j.code}${j.team ? ` · ${j.team}` : ""}${j.locations.length ? ` · ${j.locations.join(", ")}` : ""} · ${labelOf(j.employment_type)}`}
        crumbs={[{ label: "Home", to: "/" }, { label: "Jobs", to: "/jobs" }, { label: j.title }]}
        actions={
          <>
            <Badge variant={statusVariant(j.status)} className="self-center">
              {labelOf(j.status)}
            </Badge>
            {canMove && j.status !== "closed" && j.status !== "archived" && (
              <Button variant="outline" onClick={() => setRediscover(true)}>
                <History /> Find past candidates
              </Button>
            )}
            {canManage && next && (
              <Button
                variant={next === "publish" ? "default" : "outline"}
                onClick={() => act.mutate(next)}
                disabled={act.isPending}
              >
                {next === "publish" ? <Play /> : next === "hold" ? <Pause /> : <RotateCcw />}
                {next === "publish" ? "Publish" : next === "hold" ? "Put on hold" : "Reopen"}
              </Button>
            )}
            {canManage && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="icon" aria-label="More job actions">
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => clone.mutate(false)}>
                    <Copy /> Copy as a new draft
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => clone.mutate(true)}>
                    <Copy /> Save as template
                  </DropdownMenuItem>
                  {j.status !== "closed" && j.status !== "archived" && (
                    <DropdownMenuItem onSelect={() => act.mutate("close")}>
                      <XCircle /> Close job
                    </DropdownMenuItem>
                  )}
                  {j.status !== "archived" && (
                    <DropdownMenuItem onSelect={() => act.mutate("archive")}>
                      <Archive /> Archive
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </>
        }
      />
      {j.status === "draft" && j.description_status !== "approved" && (
        <p className="mb-4 rounded-xl bg-warning/15 px-4 py-3 text-sm" role="note">
          This job is a draft. Write or generate the description and approve it, then publish.
        </p>
      )}
      <div
        role="tablist"
        aria-label="Job sections"
        className="mb-5 flex gap-1 overflow-x-auto rounded-xl bg-muted p-1"
      >
        {TABS.filter(
          ([k]) =>
            (k !== "sources" || can(roles, "careers.manage")) &&
            (k !== "hiring" || can(roles, "verification.view")) &&
            ((k !== "shortlist" && k !== "screening") || can(roles, "screening.view")),
        ).map(([k, label]) => (
          <button
            key={k}
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={cn(
              "whitespace-nowrap rounded-lg px-4 py-1.5 text-sm font-semibold",
              tab === k ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "pipeline" && (
        <PipelineTab
          jobId={j.id}
          canMove={canMove}
          canAdd={canAdd && j.status !== "closed" && j.status !== "archived"}
        />
      )}
      {tab === "details" && <DetailsTab job={j} canEdit={canManage} canAi={can(roles, "ai.use")} />}
      {tab === "stages" && <StagesTab job={j} canEdit={canManage} />}
      {tab === "team" && <TeamTab job={j} canEdit={canManage} />}
      {tab === "shortlist" && (
        <ShortlistTab
          jobId={j.id}
          canManage={can(roles, "screening.manage")}
          onGoScoring={() => setTab("screening")}
        />
      )}
      {tab === "screening" && (
        <ScreeningTab jobId={j.id} canManage={can(roles, "screening.manage")} />
      )}
      {tab === "hiring" && <JobHiringTab jobId={j.id} canEdit={canManage} />}
      {tab === "sources" && <SourcesTab jobId={j.id} canEdit={can(roles, "careers.manage")} />}
      <RediscoverDialog
        jobId={j.id}
        jobTitle={j.title}
        open={rediscover}
        onOpenChange={setRediscover}
        canAdd={canAdd}
      />
    </div>
  );
}

import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { CalendarClock, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { AvailabilityPanel } from "@/components/interviews/AvailabilityPanel";
import { DrivesPanel } from "@/components/interviews/DrivesPanel";
import { InterviewCalendar } from "@/components/interviews/InterviewCalendar";
import { InterviewDrawer } from "@/components/interviews/InterviewDrawer";
import { TranscriptSearchPanel } from "@/components/interviews/TranscriptSearchPanel";
import { ScheduleDialog } from "@/components/interviews/ScheduleDialog";
import { StatusBadge, Tabs, fmtTime } from "@/components/interviews/bits";
import { EmptyState } from "@/components/shell/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { app, qs } from "@/lib/app-api";
import type { InterviewRow } from "@/lib/interviews-types";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";

export const Route = createFileRoute("/_app/interviews")({ component: InterviewsPage });

const TABS = [
  ["calendar", "Calendar"],
  ["list", "List"],
  ["scorecards", "My scorecards"],
  ["search", "Search transcripts"],
  ["drives", "Walk-in drives"],
  ["hours", "My hours and load"],
] as const;

function InterviewsPage() {
  const { data: session } = useSession();
  const roles = session?.user.roles ?? [];
  const canManage = can(roles, "interviews.manage");
  const canTranscripts = can(roles, "transcripts.view");
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("calendar");
  const [mineOnly, setMineOnly] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [scheduling, setScheduling] = useState(false);

  const rows = useQuery({
    queryKey: ["interviews", mineOnly],
    queryFn: () =>
      app<{ items: InterviewRow[] }>(
        `/interviews${qs({
          from: new Date(Date.now() - 45 * 86_400_000).toISOString(),
          to: new Date(Date.now() + 90 * 86_400_000).toISOString(),
          mine: mineOnly ? "true" : undefined,
          limit: 500,
        })}`,
      ),
  });
  const waiting = useQuery({
    queryKey: ["interviews", "waiting"],
    queryFn: () =>
      app<{ items: InterviewRow[] }>(`/interviews${qs({ status: "requested", limit: 200 })}`),
  });
  const items = useMemo(() => rows.data?.items ?? [], [rows.data]);
  const owe = useMemo(
    () =>
      items.filter(
        (i) =>
          i.my_scorecard !== null &&
          i.my_scorecard !== "submitted" &&
          ["scheduled", "completed"].includes(i.status) &&
          i.ends_at &&
          new Date(i.ends_at).getTime() < Date.now(),
      ),
    [items],
  );
  const upcoming = items.filter(
    (i) => i.status === "scheduled" && new Date(i.starts_at!).getTime() >= Date.now() - 3600_000,
  );

  return (
    <>
      <PageHeader
        title="Interviews"
        description="Schedule, run and score interviews. Candidates pick a time that suits the whole panel."
        actions={
          canManage && (
            <Button onClick={() => setScheduling(true)} data-testid="schedule-interview">
              <Plus /> Schedule interview
            </Button>
          )
        }
      />
      <Tabs
        tabs={canTranscripts ? TABS : TABS.filter(([k]) => k !== "search")}
        value={tab}
        onChange={setTab}
        label="Interview sections"
      />

      {tab === "calendar" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={mineOnly}
                onChange={(e) => setMineOnly(e.target.checked)}
              />
              Only interviews I sit on
            </label>
            {(waiting.data?.items.length ?? 0) > 0 && (
              <span className="rounded-full bg-warning/20 px-3 py-1 text-xs font-semibold text-warning-text">
                {waiting.data!.items.length} waiting for the candidate to pick a time
              </span>
            )}
          </div>
          {rows.isPending ? (
            <Skeleton className="h-96" />
          ) : (
            <InterviewCalendar rows={items} onOpen={setOpen} />
          )}
        </div>
      )}

      {tab === "list" && (
        <div className="space-y-6">
          <Section
            title="Waiting for the candidate"
            rows={waiting.data?.items ?? []}
            onOpen={setOpen}
            empty="Nobody is waiting."
          />
          <Section
            title="Coming up"
            rows={upcoming}
            onOpen={setOpen}
            empty="No interviews are booked."
          />
        </div>
      )}

      {tab === "scorecards" &&
        (owe.length === 0 ? (
          <EmptyState
            icon={CalendarClock}
            title="No scorecards waiting for you"
            description="After an interview you sit on, your scorecard shows up here until you submit it."
          />
        ) : (
          <ul className="space-y-2" data-testid="owed-scorecards">
            {owe.map((i) => (
              <li
                key={i.id}
                className="surface-card flex items-center justify-between gap-3 px-4 py-3 text-sm"
              >
                <span>
                  <strong>{i.candidate.name}</strong> · {i.job.title} ·{" "}
                  {fmtTime(i.starts_at, i.timezone)}
                </span>
                <Button asChild size="sm">
                  <Link to="/interviews/$interviewId" params={{ interviewId: i.id }}>
                    {i.my_scorecard === "draft" ? "Finish scorecard" : "Write scorecard"}
                  </Link>
                </Button>
              </li>
            ))}
          </ul>
        ))}

      {tab === "search" && canTranscripts && <TranscriptSearchPanel />}
      {tab === "drives" && <DrivesPanel canManage={canManage} />}
      {tab === "hours" && <AvailabilityPanel canSeeTeam={canManage} />}

      <InterviewDrawer id={open} canManage={canManage} onClose={() => setOpen(null)} />
      {scheduling && <ScheduleDialog open onOpenChange={setScheduling} />}
    </>
  );
}

function Section({
  title,
  rows,
  onOpen,
  empty,
}: {
  title: string;
  rows: InterviewRow[];
  onOpen: (id: string) => void;
  empty: string;
}) {
  return (
    <section>
      <h2 className="mb-2 font-display text-base font-semibold">{title}</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((i) => (
            <li key={i.id}>
              <button
                onClick={() => onOpen(i.id)}
                className="surface-card flex w-full flex-wrap items-center justify-between gap-2 px-4 py-3 text-left text-sm hover:bg-accent/40"
              >
                <span>
                  <strong>{i.candidate.name}</strong> · {i.job.title}
                </span>
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  {fmtTime(i.starts_at, i.timezone)} <StatusBadge status={i.status} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

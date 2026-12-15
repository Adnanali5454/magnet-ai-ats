import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import {
  Briefcase,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Inbox,
  ListChecks,
  Map as MapIcon,
  PlayCircle,
  Upload,
  Users,
  type LucideIcon,
} from "lucide-react";
import { RoleJourneyCard } from "@/components/home/RoleJourneyCard";
import { StatusStrip } from "@/components/home/StatusStrip";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { hasAccess, featureById, type HomeCountKey } from "@/lib/hubs";
import { journeysForRoles, type HomeData } from "@/lib/home-journeys";
import { roleNames } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/")({ component: HomePage });

type HomeCounts = HomeData;

const NEEDS_ME = [
  "applicationsToReview",
  "interviewsToday",
  "feedbackDue",
  "tasksDue",
  "approvalsWaiting",
] as const;

const CARDS: {
  key: HomeCountKey;
  label: string;
  hint: string;
  icon: LucideIcon;
  to: string;
}[] = [
  {
    key: "applicationsToReview",
    label: "Applications to review",
    hint: "New people waiting for a first look",
    icon: Users,
    to: "/pipeline",
  },
  {
    key: "tasksDue",
    label: "Tasks due",
    hint: "Your to-dos for today, including late candidates",
    icon: ListChecks,
    to: "/tasks",
  },
  {
    key: "feedbackDue",
    label: "Feedback due",
    hint: "Scorecards you still owe",
    icon: ClipboardCheck,
    to: "/pipeline",
  },
  {
    key: "interviewsToday",
    label: "Interviews today",
    hint: "Interviews you are on the panel for today",
    icon: CalendarClock,
    to: "/interviews",
  },
  {
    key: "approvalsWaiting",
    label: "Approvals waiting",
    hint: "Requisitions for you to approve",
    icon: Inbox,
    to: "/requisitions",
  },
];

const OVERVIEW: { key: HomeCountKey; label: string; icon: LucideIcon; to: string }[] = [
  { key: "jobsOpen", label: "Jobs open", icon: Briefcase, to: "/jobs" },
  { key: "candidates", label: "Candidates", icon: Users, to: "/candidates" },
];

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

const TILES: { label: string; hint: string; to: string; icon: LucideIcon; feature: string }[] = [
  {
    label: "Create a job",
    hint: "Open a role and write it up",
    to: "/jobs",
    icon: Briefcase,
    feature: "jobs",
  },
  {
    label: "Upload resumes",
    hint: "Drop a pile and let Magnet read it",
    to: "/intake",
    icon: Upload,
    feature: "intake",
  },
  {
    label: "Schedule an interview",
    hint: "Book a time with a candidate",
    to: "/interviews",
    icon: CalendarClock,
    feature: "interviews",
  },
];

function HomePage() {
  const { data: session } = useSession();
  const counts = useQuery({ queryKey: ["home"], queryFn: () => api<HomeCounts>("/home") });
  const first = session?.user.name.split(" ")[0] ?? "there";
  const roles = session?.user.roles ?? [];
  const total = counts.data ? NEEDS_ME.reduce((a, k) => a + (counts.data![k] ?? 0), 0) : null;
  const cards = journeysForRoles(roles);
  const tiles = TILES.filter((t) => {
    const f = featureById(t.feature);
    return f && hasAccess(roles, f.access);
  });
  const waiting = CARDS.filter((c) => (counts.data?.[c.key] ?? 0) > 0);

  return (
    <>
      <PageHeader
        title={`${greeting()}, ${first}`}
        description={`What needs you today in ${session?.user.workspaceName ?? "your"} workspace${session ? ` as ${roleNames(session.user.roles).join(", ") || "a member"}` : ""}.`}
      />

      <section aria-labelledby="quick" className="mb-8">
        <h2 id="quick" className="mb-3 text-eyebrow">
          Start something
        </h2>
        <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            ...tiles,
            {
              label: "Open the map",
              hint: "Find anything, follow a guide",
              to: "/map",
              icon: MapIcon,
              feature: "help-map",
            },
          ].map((t) => (
            <li key={t.label}>
              <Link
                to={t.to}
                className="surface-card hover-lift flex h-full items-center gap-3 p-3.5"
              >
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground">
                  <t.icon className="size-5" aria-hidden="true" />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-bold leading-snug">{t.label}</span>
                  <span className="hidden text-xs text-muted-foreground sm:block">{t.hint}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="needs-me" className="mb-8" data-tour="needs-me">
        <h2 id="needs-me" className="mb-3 text-eyebrow">
          What needs me today
        </h2>
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
          {CARDS.map((c) => {
            const n = counts.data?.[c.key];
            return (
              <li key={c.key}>
                <Link to={c.to} className="surface-card hover-lift block h-full p-3.5 sm:p-4">
                  <div className="flex items-center justify-between">
                    <span className="grid size-9 place-items-center rounded-xl bg-accent text-primary-text">
                      <c.icon className="size-[1.1rem]" aria-hidden="true" />
                    </span>
                    {n ? <Badge variant="pole">Needs you</Badge> : null}
                  </div>
                  <div
                    className={cn(
                      "mt-3 font-display text-3xl font-bold",
                      n ? "text-pole-text" : "",
                    )}
                  >
                    {counts.isPending ? <Skeleton className="h-9 w-10" /> : (n ?? "-")}
                  </div>
                  <div className="mt-1 text-sm font-semibold">{c.label}</div>
                  <div className="hidden text-xs text-muted-foreground sm:block">{c.hint}</div>
                </Link>
              </li>
            );
          })}
        </ul>
        {waiting.length > 0 && (
          <ul className="mt-4 space-y-1.5" aria-label="Needs me list" data-testid="needs-me-list">
            {waiting.map((c) => (
              <li key={c.key}>
                <Link
                  to={c.to}
                  className="flex items-center gap-3 rounded-xl border border-pole/40 bg-pole/10 px-4 py-2.5 text-sm hover:bg-pole/20"
                >
                  <c.icon className="size-4 text-pole-text" aria-hidden="true" />
                  <span className="font-semibold">
                    {counts.data?.[c.key]} {c.label.toLowerCase()}
                  </span>
                  <span className="text-muted-foreground">{c.hint}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {total === 0 && (
          <p className="mt-4 flex items-start gap-2 rounded-xl bg-muted/70 px-4 py-3 text-sm text-muted-foreground">
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
            <span>
              You are all caught up. Anything that needs you shows up here first, newest on top.
            </span>
          </p>
        )}
        <ul className="mt-3 grid grid-cols-2 gap-3 sm:max-w-md" aria-label="Overview">
          {OVERVIEW.map((o) => (
            <li key={o.key}>
              <Link to={o.to} className="surface-card hover-lift flex items-center gap-3 p-3.5">
                <o.icon className="size-5 text-primary-text" aria-hidden="true" />
                <span className="font-display text-2xl font-bold">
                  {counts.isPending ? "-" : (counts.data?.[o.key] ?? 0)}
                </span>
                <span className="text-sm text-muted-foreground">{o.label}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="journeys" className="mb-8">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <h2 id="journeys" className="text-eyebrow">
            Your journey
          </h2>
          <Link
            to="/map"
            search={{ tab: "journeys" }}
            className="inline-flex items-center gap-1 text-xs font-bold text-primary-text hover:underline"
          >
            <PlayCircle className="size-3.5" aria-hidden="true" /> See every journey
          </Link>
        </div>
        {cards.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            You do not have a role yet. Ask a Magnet Admin to give you one.
          </p>
        ) : (
          <div className={cn("grid gap-4", cards.length > 1 && "lg:grid-cols-2")}>
            {cards.map((j) => (
              <RoleJourneyCard key={j.role} j={j} data={counts.data} />
            ))}
          </div>
        )}
      </section>

      <StatusStrip />
    </>
  );
}

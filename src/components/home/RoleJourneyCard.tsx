import { Link } from "@tanstack/react-router";
import { ArrowRight, Check, Circle } from "lucide-react";
import { roleProgress, type HomeData, type RoleJourney } from "@/lib/home-journeys";
import { cn } from "@/lib/utils";

/** "Your journey" card for one role. Each tick comes from real data (jobs exist, applications exist, interviews booked ...). */
export function RoleJourneyCard({ j, data }: { j: RoleJourney; data: HomeData | undefined }) {
  const prog = roleProgress(j, data);
  const pct = Math.round((prog.done / prog.total) * 100);
  return (
    <article
      className="surface-card p-4 sm:p-5"
      aria-label={`Your journey: ${j.title}`}
      data-testid="role-journey"
      data-role={j.role}
    >
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h3 className="font-display text-base font-bold">Your journey: {j.title}</h3>
        <span className="text-xs text-muted-foreground">
          {data ? `${prog.done} of ${prog.total} steps done` : "Loading your progress"}
        </span>
      </div>
      <p className="text-sm text-muted-foreground">{j.intro}</p>
      <div
        className="mt-3 h-2 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={data ? pct : 0}
        aria-label={`${j.title} progress`}
      >
        <div
          className="h-full rounded-full bg-primary motion-safe:transition-all"
          style={{ width: `${data ? pct : 0}%` }}
        />
      </div>
      <ol className="mt-4 space-y-1.5">
        {j.steps.map((s, i) => {
          const done = !!data && s.done(data);
          const next = i === prog.nextIndex;
          return (
            <li key={s.title}>
              <Link
                to={s.to}
                className={cn(
                  "flex items-start gap-3 rounded-xl px-3 py-2 text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
                  next && "bg-accent",
                )}
                aria-current={next ? "step" : undefined}
              >
                {done ? (
                  <Check
                    className="mt-0.5 size-4 shrink-0 rounded-full bg-success p-0.5 text-white"
                    aria-label="Done"
                  />
                ) : (
                  <Circle
                    className={cn(
                      "mt-0.5 size-4 shrink-0",
                      next ? "text-primary-text" : "text-muted-foreground",
                    )}
                    aria-hidden="true"
                  />
                )}
                <span className="min-w-0 flex-1">
                  <span
                    className={cn("font-semibold", done && "text-muted-foreground line-through")}
                  >
                    {s.title}
                  </span>
                  <span className="block text-xs text-muted-foreground">{s.what}</span>
                </span>
                {next && (
                  <span className="inline-flex shrink-0 items-center gap-1 text-xs font-bold text-primary-text">
                    Do this next <ArrowRight className="size-3" aria-hidden="true" />
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ol>
    </article>
  );
}

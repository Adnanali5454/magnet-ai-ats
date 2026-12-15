import { useNavigate } from "@tanstack/react-router";
import { ArrowDown, ArrowRight, Clock, Play } from "lucide-react";
import { Fragment } from "react";
import { splitWhere } from "@/lib/go";
import { startJourney, type JourneyProgress } from "@/lib/journey-progress";
import type { JourneyView } from "@/lib/hubs";
import { cn } from "@/lib/utils";

/** Each journey as a numbered flowchart with arrows and a Start button that opens step 1 and switches the floating pill on. */
export function JourneyBoard({
  items,
  userId,
  progress,
}: {
  items: JourneyView[];
  userId: string;
  progress: JourneyProgress | null;
}) {
  const navigate = useNavigate();
  if (items.length === 0)
    return <p className="text-sm text-muted-foreground">No journeys match what you typed.</p>;
  return (
    <ul className="space-y-5" data-testid="journey-board">
      {items.map(({ journey, steps, availableCount }) => {
        const Icon = journey.icon;
        const active = progress && !progress.dismissed && progress.journeyId === journey.id;
        const at = active ? Math.min(progress.step, steps.length) : -1;
        return (
          <li key={journey.id} className="surface-card p-4 sm:p-5" data-journey={journey.id}>
            <div className="flex flex-wrap items-start gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent text-primary-text">
                <Icon className="size-5" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <h3 className="font-display text-base font-bold">{journey.title}</h3>
                <p className="text-sm text-muted-foreground">{journey.summary}</p>
                <p className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
                  <span>For {journey.who}</span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="size-3" aria-hidden="true" /> About {journey.minutes} min
                  </span>
                  <span>
                    {availableCount} of {steps.length} steps are yours
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  const to = startJourney(userId, journey.id);
                  if (to) navigate(splitWhere(to));
                }}
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:brightness-95"
              >
                <Play className="size-4" aria-hidden="true" /> {active ? "Restart" : "Start"}
                <span className="sr-only"> {journey.title}</span>
              </button>
            </div>
            <ol className="mt-4 flex flex-col gap-2 lg:flex-row lg:flex-wrap lg:items-stretch">
              {steps.map((s, i) => (
                <Fragment key={s.title + i}>
                  <li
                    className={cn(
                      "flex min-w-0 flex-1 gap-2.5 rounded-xl border p-3 text-sm lg:min-w-[10.5rem] lg:max-w-[14rem]",
                      !s.available && "border-dashed opacity-50",
                      at === i && "border-primary bg-accent ring-2 ring-primary/40",
                      at > i && "bg-muted/60",
                    )}
                  >
                    <span className="grid size-6 shrink-0 place-items-center rounded-full bg-primary text-xs font-bold text-primary-foreground">
                      {i + 1}
                    </span>
                    <span className="min-w-0">
                      <span className="block font-semibold leading-snug">{s.title}</span>
                      <span className="mt-0.5 block text-xs text-muted-foreground">{s.what}</span>
                      {!s.available && (
                        <span className="mt-1 block text-xs text-pole-text">
                          Another role does this
                        </span>
                      )}
                    </span>
                  </li>
                  {i < steps.length - 1 && (
                    <li
                      aria-hidden="true"
                      className="grid place-items-center text-muted-foreground lg:px-0.5"
                    >
                      <ArrowRight className="hidden size-4 lg:block" />
                      <ArrowDown className="size-4 lg:hidden" />
                    </li>
                  )}
                </Fragment>
              ))}
            </ol>
          </li>
        );
      })}
    </ul>
  );
}

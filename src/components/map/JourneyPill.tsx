import { useNavigate, useRouterState } from "@tanstack/react-router";
import { ArrowRight, CheckCircle2, Map as MapIcon, Route, X } from "lucide-react";
import { useEffect } from "react";
import { Link } from "@tanstack/react-router";
import { splitWhere } from "@/lib/go";
import { nextStep, pillModel, stepAfterNavigation, writeProgress } from "@/lib/journey-progress";
import { JOURNEYS } from "@/lib/hubs";
import { useJourneyProgress } from "./useJourney";

/**
 * The floating "Journey: Fill a role end to end, step 3 of 8, Next: ..." pill. It follows the person across pages, moves its step when
 * they open the page of a later step, can be dismissed with the X or Esc, and remembers the step per person in localStorage.
 */
export function JourneyPill({ userId }: { userId: string }) {
  const progress = useJourneyProgress(userId);
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  // Move the step forward when the person opens the page of a later step.
  useEffect(() => {
    if (!progress || progress.dismissed) return;
    const j = JOURNEYS.find((x) => x.id === progress.journeyId);
    if (!j || progress.step >= j.steps.length) return;
    const s = stepAfterNavigation(j, progress.step, pathname);
    if (s !== progress.step) writeProgress(userId, { ...progress, step: s });
  }, [pathname, progress, userId]);

  const dismiss = () => progress && writeProgress(userId, { ...progress, dismissed: true });

  // Esc closes the pill when nothing else (a dialog, a text box) is using the key.
  useEffect(() => {
    if (!progress || progress.dismissed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      if (document.querySelector('[role="dialog"]')) return;
      dismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progress]);

  const m = pillModel(progress);
  if (!m || !progress) return null;

  const go = (where: string) => navigate(splitWhere(where));
  const onNext = () => {
    const to = nextStep(userId, progress);
    if (to) go(to);
  };

  return (
    <div
      role="region"
      aria-label="Journey progress"
      data-testid="journey-pill"
      className="fixed bottom-20 left-3 right-[4.75rem] z-40 flex max-w-2xl items-center gap-3 rounded-2xl border border-border bg-card px-4 py-2.5 shadow-xl motion-safe:animate-in motion-safe:slide-in-from-bottom-2 lg:bottom-4 lg:left-[calc(50%+8rem)] lg:right-auto lg:w-[min(44rem,calc(100vw-24rem))] lg:max-w-none lg:-translate-x-1/2"
    >
      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground">
        {m.done ? (
          <CheckCircle2 className="size-5" aria-hidden="true" />
        ) : (
          <Route className="size-5" aria-hidden="true" />
        )}
      </span>
      <div className="min-w-0 flex-1 text-sm">
        <div className="truncate font-semibold">{m.done ? `Done: ${m.title}` : m.label}</div>
        <div className="truncate text-xs text-muted-foreground">
          {m.done
            ? "You have been through every step."
            : m.next
              ? `Now: ${m.current.title}. Next: ${m.next.title}`
              : `Last step: ${m.current.title}`}
        </div>
      </div>
      {!m.done && (
        <button
          type="button"
          onClick={() => go(m.current.where)}
          className="hidden h-9 shrink-0 rounded-xl border px-3 text-xs font-semibold hover:bg-muted xl:inline-flex xl:items-center"
        >
          Open this step
        </button>
      )}
      {!m.done && (
        <button
          type="button"
          onClick={onNext}
          className="inline-flex h-9 shrink-0 items-center gap-1 rounded-xl bg-primary px-3 text-xs font-bold text-primary-foreground hover:brightness-95"
        >
          {m.next ? "Next" : "Finish"} <ArrowRight className="size-3.5" aria-hidden="true" />
        </button>
      )}
      <Link
        to="/map"
        className="hidden size-9 shrink-0 place-items-center rounded-xl hover:bg-muted sm:grid"
        aria-label="Open the map"
      >
        <MapIcon className="size-4" aria-hidden="true" />
      </Link>
      <button
        type="button"
        onClick={dismiss}
        className="grid size-9 shrink-0 place-items-center rounded-xl text-muted-foreground hover:bg-muted"
        aria-label="Close the journey pill"
      >
        <X className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}

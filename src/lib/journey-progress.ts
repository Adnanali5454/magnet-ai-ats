/**
 * Journey progress for the floating pill: which journey a person started, which step they are on, and how the step moves as they
 * open pages. Pure logic plus a small per-person localStorage store (every access is wrapped: private windows and blocked storage
 * must not break the page). Pattern borrowed from an earlier project by the same author.
 */
import { JOURNEYS, type Journey, type JourneyStep } from "./hubs";

export interface JourneyProgress {
  journeyId: string;
  /** zero based index of the step the person is on */
  step: number;
  dismissed?: boolean;
}

const key = (userId: string) => `magnet.journey.v1.${userId}`;

export function readProgress(userId: string): JourneyProgress | null {
  try {
    const raw = window.localStorage.getItem(key(userId));
    if (!raw) return null;
    const p = JSON.parse(raw) as JourneyProgress;
    if (typeof p.journeyId !== "string" || typeof p.step !== "number") return null;
    return JOURNEYS.some((j) => j.id === p.journeyId) ? p : null;
  } catch {
    return null;
  }
}

export function writeProgress(userId: string, p: JourneyProgress | null): void {
  try {
    if (p) window.localStorage.setItem(key(userId), JSON.stringify(p));
    else window.localStorage.removeItem(key(userId));
  } catch {
    /* storage unavailable: the pill simply does not persist */
  }
  try {
    window.dispatchEvent(new CustomEvent("magnet:journey-changed"));
  } catch {
    /* not in a browser */
  }
}

/** The path part of a step's `where` (`/jobs#screening` becomes `/jobs`). */
export const basePath = (where: string): string => where.split("#")[0].split("?")[0] || "/";

/** True when the page at `path` is the place the step happens. */
export function pathMatchesStep(step: JourneyStep, path: string): boolean {
  const base = basePath(step.where);
  const clean = path.split("?")[0].split("#")[0] || "/";
  return base === "/" ? clean === "/" : clean === base || clean.startsWith(base + "/");
}

/**
 * The step the pill should show after the person opened `path`. It moves forward to the first later step whose page this is, and only
 * when the current step's own page is not this one. It never moves back. Out-of-range steps are clamped.
 */
export function stepAfterNavigation(journey: Journey, step: number, path: string): number {
  const last = journey.steps.length - 1;
  const cur = Math.min(Math.max(step, 0), last);
  if (pathMatchesStep(journey.steps[cur], path)) return cur;
  for (let j = cur + 1; j <= last; j++) if (pathMatchesStep(journey.steps[j], path)) return j;
  return cur;
}

export interface PillModel {
  journeyId: string;
  title: string;
  /** one based */
  n: number;
  total: number;
  current: JourneyStep;
  next?: JourneyStep;
  done: boolean;
  /** "Journey: Fill a role end to end, step 3 of 8" */
  label: string;
}

export function pillModel(progress: JourneyProgress | null): PillModel | null {
  if (!progress || progress.dismissed) return null;
  const journey = JOURNEYS.find((j) => j.id === progress.journeyId);
  if (!journey) return null;
  const total = journey.steps.length;
  const i = Math.min(Math.max(progress.step, 0), total - 1);
  const done = progress.step >= total;
  return {
    journeyId: journey.id,
    title: journey.title,
    n: done ? total : i + 1,
    total,
    current: journey.steps[i],
    next: journey.steps[i + 1],
    done,
    label: `Journey: ${journey.title}, step ${done ? total : i + 1} of ${total}`,
  };
}

/** Start a journey on step 1. Returns the route of step 1. */
export function startJourney(userId: string, journeyId: string): string | null {
  const j = JOURNEYS.find((x) => x.id === journeyId);
  if (!j) return null;
  writeProgress(userId, { journeyId, step: 0 });
  return j.steps[0].where;
}

/** Move to the next step (or mark the journey done). Returns the route to open, or null when finished. */
export function nextStep(userId: string, p: JourneyProgress): string | null {
  const j = JOURNEYS.find((x) => x.id === p.journeyId);
  if (!j) return null;
  const to = p.step + 1;
  if (to >= j.steps.length) {
    writeProgress(userId, { ...p, step: j.steps.length });
    return null;
  }
  writeProgress(userId, { ...p, step: to });
  return j.steps[to].where;
}

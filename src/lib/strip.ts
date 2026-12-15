/** Logic behind the journey strip at the top of every staff feature page: which step the person is probably on, and the next best action. */
import { findFeature, type Feature, type HomeCountKey, type JourneyStep } from "./hubs";
import { pathMatchesStep } from "./journey-progress";

/** Routes where the strip never shows: the pages that already teach (Home, hubs, map, detail pages). */
export function stripExcluded(pathname: string): boolean {
  return (
    pathname === "/" ||
    pathname === "/map" ||
    pathname.startsWith("/hub/") ||
    pathname.startsWith("/feature/")
  );
}

/** The feature whose strip belongs on this page, or undefined when none should show. */
export function stripFeature(pathname: string): Feature | undefined {
  if (stripExcluded(pathname)) return undefined;
  const f = findFeature(pathname);
  if (!f || f.hubPage || f.kind === "public" || f.status === "soon") return undefined;
  return f;
}

/**
 * The step the person is probably on: the single step whose page is the current page. When several steps share the page (a tab of the
 * same route) or none do, nothing is highlighted rather than guessing.
 */
export function inferStep(steps: readonly JourneyStep[], pathname: string): number | null {
  const hits = steps.map((s, i) => (pathMatchesStep(s, pathname) ? i : -1)).filter((i) => i >= 0);
  if (hits.length !== 1) return null;
  // A step whose page is only the feature's landing page matches every visit; ignore it when the person is deeper than that.
  return hits[0];
}

export interface NextAction {
  text: string;
  to: string;
}

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

type Counts = Partial<Record<HomeCountKey, number>>;

/** The best next thing to do on this feature from live counts, or null when nothing is waiting or the counts are not loaded. */
export function nextBestAction(feature: Feature, counts: Counts | undefined): NextAction | null {
  if (!counts) return null;
  const n = (k: HomeCountKey) => counts[k] ?? 0;
  switch (feature.id) {
    case "tasks":
      return n("tasksDue") > 0
        ? { text: `Finish the ${plural(n("tasksDue"), "task")} due today`, to: "/tasks" }
        : null;
    case "pipeline":
    case "candidates":
    case "screening":
      return n("applicationsToReview") > 0
        ? {
            text: `Score the ${plural(n("applicationsToReview"), "new applicant")}`,
            to: "/pipeline",
          }
        : null;
    case "scorecards":
      return n("feedbackDue") > 0
        ? { text: `Submit the ${plural(n("feedbackDue"), "scorecard")} you owe`, to: "/interviews" }
        : null;
    case "interviews":
      if (n("interviewsToday") > 0)
        return {
          text: `Get ready for ${plural(n("interviewsToday"), "interview")} today`,
          to: "/interviews",
        };
      return n("feedbackDue") > 0
        ? { text: `Submit the ${plural(n("feedbackDue"), "scorecard")} you owe`, to: "/interviews" }
        : null;
    case "requisitions":
      return n("approvalsWaiting") > 0
        ? {
            text: `Decide on ${plural(n("approvalsWaiting"), "requisition")} waiting for you`,
            to: "/requisitions",
          }
        : null;
    case "offers":
    case "offer-approval":
      return n("offersWaiting") > 0
        ? { text: `Move ${plural(n("offersWaiting"), "offer")} forward`, to: "/offers" }
        : null;
    case "jobs":
      return counts.jobsOpen === 0 ? { text: "Open your first job", to: "/jobs" } : null;
    default: {
      if (feature.needs && n(feature.needs) > 0)
        return { text: `${n(feature.needs)} waiting for you here`, to: feature.route };
      return null;
    }
  }
}

const key = (id: string) => `magnet.strip.${id}`;

/** Remembered open or closed state of a feature's strip. undefined means the person never chose. */
export function readStripOpen(id: string): boolean | undefined {
  try {
    const v = window.localStorage.getItem(key(id));
    return v === "1" ? true : v === "0" ? false : undefined;
  } catch {
    return undefined;
  }
}
export function writeStripOpen(id: string, open: boolean): void {
  try {
    window.localStorage.setItem(key(id), open ? "1" : "0");
  } catch {
    /* storage unavailable */
  }
}

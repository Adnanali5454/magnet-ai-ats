import type { LucideIcon } from "lucide-react";
import type { Capability } from "@/lib/roles";

export type HubId =
  | "today"
  | "hiring"
  | "talent"
  | "interviews"
  | "offers"
  | "sources"
  | "messages"
  | "insights"
  | "setup"
  | "help"
  | "more";

/** A capability, any one of several capabilities, or "signed-in" (every Magnet role). Reuses src/lib/roles.ts, never widens it. */
export type Access = Capability | readonly Capability[] | "signed-in";

/** Keys of the counts GET /api/home returns. */
export type HomeCountKey =
  | "jobsOpen"
  | "candidates"
  | "applicationsToReview"
  | "interviewsToday"
  | "feedbackDue"
  | "tasksDue"
  | "offersWaiting"
  | "approvalsWaiting";

export interface HubDef {
  id: HubId;
  label: string;
  /** Shorter name for the narrow sidebar row; the hub page uses the full label */
  short?: string;
  icon: LucideIcon;
  /** One plain sentence on the hub page: what this area is for */
  purpose: string;
  /** Section titles, in order. Features name one of these. */
  sections: readonly string[];
  /** Setup and Help live in the sidebar footer, not in the row list */
  footer?: boolean;
}

export interface JourneyStep {
  title: string;
  /** What to do, in plain words */
  what: string;
  /** A route (`/jobs`) or a route with an anchor/hint (`/jobs#screening`) */
  where: string;
  tip: string;
  /** Optional: the feature this step is about (drives "available for you" and the related lists) */
  feature?: string;
}

export interface FeatureTools {
  /** REST resources under /api/v1 (`/api/v1/jobs`). Empty when the feature has no public REST resource. */
  rest: string[];
  /** MCP tool names from docs/mcp-tools/*.md */
  mcp: string[];
  /** The doc to read */
  doc?: string;
}

export interface Feature {
  id: string;
  hub: HubId;
  section: string;
  /** staff page behind sign-in, or a public page (candidates, tokens, feeds) that is not in the sidebar */
  kind?: "staff" | "public";
  /** A route that exists in the route tree. Public routes may hold `$param` placeholders. */
  route: string;
  /** More path prefixes this feature owns (detail pages such as /jobs/abc) */
  covers?: readonly string[];
  /** Short name for sidebar rows and breadcrumbs */
  label: string;
  /** Plain verb title for cards and the palette: "Open a role" */
  verb: string;
  /** What it does and when to use it. At least 8 words. */
  description: string;
  minutes?: number;
  icon: LucideIcon;
  access: Access;
  /** "live" works today; "soon" shows the honest coming-soon page */
  status: "live" | "soon";
  /** For `soon`: when it arrives (docs/CHANGELOG.md) */
  phase?: string;
  /** Primary features are sidebar rows. Secondary ones are tabs or parts of a page and only appear on hub pages and in the palette. */
  primary?: boolean;
  /** For secondary features: where on the page to find it ("Open a job, then the Screening tab") */
  where?: string;
  /** Press g then this key (primary features only) */
  goKey?: string;
  /** Words people might type in the palette */
  keywords?: string;
  /** Amber count: items waiting for a person */
  needs?: HomeCountKey;
  /** Plain count shown on the card */
  stat?: HomeCountKey;
  journey: JourneyStep[];
  related?: string[];
  tools: FeatureTools;
  /** The page of a hub itself (generated) */
  hubPage?: boolean;
}

export interface Journey {
  id: string;
  title: string;
  summary: string;
  icon: LucideIcon;
  /** Who usually walks it */
  who: string;
  minutes: number;
  keywords?: string;
  steps: JourneyStep[];
}

/** The long-form text behind a feature detail page (/feature/$id). Kept apart from the registry rows so each row stays short. */
export interface FeatureDetail {
  /** One or two plain sentences: who uses this, in what situation, and which roles can open it. */
  who: string;
  /** 3 or more specific tips that are true of the real page (names of tabs, buttons, limits). No generic filler. */
  tips: string[];
  /** 2 or more mistakes people really make here and how to avoid them. */
  mistakes: string[];
  /** Data this feature creates or changes (plain words, for example "A job in Draft status"). */
  creates: string[];
  /** Data this feature reads (plain words). */
  reads: string[];
  /** Keyboard shortcuts that exist in the page code (only real ones). */
  shortcuts?: { keys: string; what: string }[];
}

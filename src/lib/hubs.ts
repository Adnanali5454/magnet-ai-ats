/**
 * The Magnet navigation registry: the single source of truth for hubs, features and journeys.
 * The sidebar, the hub pages (/hub/$hub), the command palette, the "coming soon" pages and the registry test all read this file.
 * Pattern borrowed from an earlier project by the same author, rebuilt for Magnet's roles and capabilities.
 *
 * RULE (CLAUDE.md): any new page must be added to the feature data in src/lib/hubs-data/ with a description (8+ words) and a journey
 * (3+ steps) in the same change. tests/ui/nav_registry.test.ts fails otherwise.
 *
 * Pure and browser safe: no server imports. Visibility reuses the capability table in src/lib/roles.ts and never widens it.
 */
import { MoreHorizontal, type LucideIcon } from "lucide-react";
import { can, ROLE_NAMES, type Capability, type RoleKey } from "@/lib/roles";
import { HUBS, HUB_ORDER } from "./hubs-data/hubs";
import { FEATURES } from "./hubs-data/features";
import { JOURNEYS } from "./hubs-data/journeys";
import { DETAILS } from "./hubs-data/details";
import type {
  FeatureDetail,
  Feature,
  HubDef,
  HubId,
  HomeCountKey,
  Journey,
  JourneyStep,
  Access,
} from "./hubs-data/types";

export type { FeatureDetail, Feature, HubDef, HubId, HomeCountKey, Journey, JourneyStep, Access };
export { HUBS, HUB_ORDER, FEATURES, JOURNEYS, DETAILS };

/** Who is asking. Only roles matter for navigation (the server re-checks everything). */
export interface NavSession {
  user: { roles: readonly string[] };
}

/** The counts the Home endpoint returns (GET /api/home). */
export type HomeCounts = Partial<Record<HomeCountKey, number>>;

/** Numbers that need a person (amber). Same list the Home page uses. */
export const NEEDS_ME_KEYS: readonly HomeCountKey[] = [
  "applicationsToReview",
  "interviewsToday",
  "feedbackDue",
  "tasksDue",
  "approvalsWaiting",
];

// ---------- access

function rolesOf(session: NavSession | undefined | null): readonly string[] {
  return session?.user.roles ?? [];
}

/** True when the roles satisfy the access rule: any one of the capabilities (or "anyone signed in"). */
export function hasAccess(roles: readonly string[], access: Access): boolean {
  if (access === "signed-in") return true;
  const list: readonly Capability[] = Array.isArray(access) ? access : [access as Capability];
  return list.some((c) => can(roles, c));
}

export function canSee(feature: Feature, session: NavSession | undefined | null): boolean {
  if (feature.kind === "public") return false;
  return hasAccess(rolesOf(session), feature.access);
}

// ---------- lookups

export const featureById = (id: string): Feature | undefined => FEATURES.find((f) => f.id === id);
export const hubById = (id: string): HubDef | undefined => HUBS.find((h) => h.id === id);

/** `/jobs/abc` and `/jobs` both belong to the jobs feature. `/` only matches exactly. */
function owns(f: Feature, path: string): boolean {
  const prefixes = [f.route, ...(f.covers ?? [])];
  return prefixes.some((p) => (p === "/" ? path === "/" : path === p || path.startsWith(p + "/")));
}

/** Pattern route (`/schedule/$token`) to a regex for public pages. */
function patternOwns(f: Feature, path: string): boolean {
  const re = new RegExp(
    "^" +
      f.route
        .replace(/[.+?^${}()|[\]\\]/g, (m) => (m === "$" ? "$" : "\\" + m))
        .replace(/\$[A-Za-z]+/g, "[^/]+") +
      "/?$",
  );
  return re.test(path);
}

/**
 * The feature that owns a path. Primary features win over secondary ones (a secondary feature is a tab or a part of a page);
 * longer prefixes win. Visibility agnostic.
 */
export function findFeature(path: string): Feature | undefined {
  const clean = path.split("?")[0].split("#")[0] || "/";
  const hubMatch = /^\/hub\/([a-z-]+)\/?$/.exec(clean);
  if (hubMatch) return FEATURES.find((f) => f.id === `hub-${hubMatch[1]}`);
  const hits = FEATURES.filter((f) =>
    f.kind === "public"
      ? patternOwns(f, clean) ||
        (f.covers ?? []).some((p) => clean === p || clean.startsWith(p + "/"))
      : owns(f, clean),
  );
  if (hits.length === 0) return undefined;
  const longest = (f: Feature) => Math.max(...[f.route, ...(f.covers ?? [])].map((p) => p.length));
  return [...hits].sort(
    (a, b) => Number(b.primary !== false) - Number(a.primary !== false) || longest(b) - longest(a),
  )[0];
}

/** The staff features this session may open, primary ones only unless `all` is set. */
export function featuresFor(session: NavSession | undefined | null, all = false): Feature[] {
  return FEATURES.filter(
    (f) => f.kind !== "public" && !f.hubPage && canSee(f, session) && (all || f.primary !== false),
  );
}

// ---------- hubs

export interface HubSection {
  title: string;
  features: Feature[];
}
export interface HubView {
  hub: HubDef;
  sections: HubSection[];
  /** every visible feature in the hub, flat, in order */
  features: Feature[];
  /** visible features shown as sidebar children (primary only) */
  rows: Feature[];
  /** for the "More" row: the hubs folded into it */
  merged?: HubId[];
}

/** The hubs this session may open, in order, with their visible sections. Hubs with nothing visible are left out. */
export function hubsFor(session: NavSession | undefined | null): HubView[] {
  const out: HubView[] = [];
  for (const hub of HUBS) {
    const features = FEATURES.filter(
      (f) => f.hub === hub.id && f.kind !== "public" && !f.hubPage && canSee(f, session),
    );
    if (hub.id !== "help" && features.length === 0) continue;
    const sections: HubSection[] = [];
    for (const title of hub.sections) {
      const inSection = features.filter((f) => f.section === title);
      if (inSection.length) sections.push({ title, features: inSection });
    }
    out.push({
      hub,
      sections,
      features,
      rows: features.filter((f) => f.primary !== false),
    });
  }
  return out;
}

export const hubFor = (session: NavSession | undefined | null, id: string): HubView | undefined =>
  hubsFor(session).find((h) => h.hub.id === id);

/** Max top-level sidebar rows: 8 for the busy roles, 6 for Interviewer, Agency and Viewer. */
export function sidebarRowLimit(session: NavSession | undefined | null): number {
  const r = rolesOf(session);
  const busy = r.some((x) =>
    ["magnet_admin", "recruiter", "hiring_manager", "coordinator"].includes(x),
  );
  return busy ? 8 : 6;
}

export interface SidebarModel {
  /** the pinned "Needs me" row (Today hub) */
  needsMe: HubView | undefined;
  /** one expandable row per other hub shown in the main list */
  hubs: HubView[];
  /** Setup and Help sit in the footer as two small buttons, never as rows */
  footer: HubView[];
  /** rows in the main list including the pinned row; always within sidebarRowLimit */
  rowCount: number;
}

export function sidebarFor(session: NavSession | undefined | null): SidebarModel {
  const all = hubsFor(session);
  const needsMe = all.find((h) => h.hub.id === "today");
  const footer = all.filter((h) => h.hub.footer);
  let hubs = all.filter((h) => h.hub.id !== "today" && !h.hub.footer);
  // Too many areas for this role: the last ones share one "More" row so the list stays short. Every page is still in it.
  const room = sidebarRowLimit(session) - (needsMe ? 1 : 0);
  if (hubs.length > room) {
    const keep = hubs.slice(0, room - 1);
    const rest = hubs.slice(room - 1);
    const more: HubView = {
      hub: {
        id: "more",
        label: "More",
        icon: MoreHorizontal,
        purpose: "The rest of your areas.",
        sections: [],
      },
      sections: [],
      features: rest.flatMap((h) => h.features),
      rows: rest.flatMap((h) => h.rows),
      merged: rest.map((h) => h.hub.id),
    };
    hubs = [...keep, more];
  }
  return { needsMe, hubs, footer, rowCount: hubs.length + (needsMe ? 1 : 0) };
}

/** Every page reachable from the sidebar rows, flat (pinned row, hub rows and footer). */
export function sidebarRoutes(model: SidebarModel): string[] {
  return [model.needsMe, ...model.hubs, ...model.footer].flatMap((h) =>
    h ? h.rows.map((f) => f.route) : [],
  );
}

/** The sidebar row that is the current page, or undefined: exactly one row or child is marked current. */
export function currentFeature(
  session: NavSession | undefined | null,
  path: string,
): Feature | undefined {
  const f = findFeature(path);
  return f && (f.hubPage || canSee(f, session)) ? f : undefined;
}

// ---------- counts

export function needsMeTotal(counts: HomeCounts | undefined): number {
  if (!counts) return 0;
  return NEEDS_ME_KEYS.reduce((a, k) => a + (counts[k] ?? 0), 0);
}

/** Amber number for a hub: the needs-a-person counts of its visible features. */
export function hubNeeds(view: HubView, counts: HomeCounts | undefined): number {
  if (!counts) return 0;
  const keys = new Set(view.features.map((f) => f.needs).filter(Boolean) as HomeCountKey[]);
  return [...keys].reduce((a, k) => a + (counts[k] ?? 0), 0);
}

// ---------- journeys

export interface JourneyView {
  journey: Journey;
  steps: (JourneyStep & { available: boolean })[];
  /** how many steps this person can open */
  availableCount: number;
}

/** Cross-feature journeys, each step marked available or not for this person. Journeys with fewer than 2 open steps are left out. */
export function journeysFor(session: NavSession | undefined | null): JourneyView[] {
  const out: JourneyView[] = [];
  for (const journey of JOURNEYS) {
    const steps = journey.steps.map((s) => {
      const f = s.feature ? featureById(s.feature) : undefined;
      const available = f ? f.kind === "public" || canSee(f, session) || !!f.hubPage : true;
      return { ...s, available };
    });
    const availableCount = steps.filter((s) => s.available).length;
    if (availableCount >= 2) out.push({ journey, steps, availableCount });
  }
  return out;
}

// ---------- palette

export interface PaletteEntry {
  kind: "feature" | "hub" | "journey";
  id: string;
  label: string;
  description: string;
  hubLabel: string;
  route: string;
  icon: LucideIcon;
  /** words people might type: used by the palette filter only */
  keywords: string;
  status: "live" | "soon";
  goKey?: string;
}

/** Everything the command palette can jump to, for this person: features (all, including parts of pages), hubs and journeys. */
export function paletteEntriesFor(session: NavSession | undefined | null): PaletteEntry[] {
  const entries: PaletteEntry[] = [];
  for (const v of hubsFor(session)) {
    entries.push({
      kind: "hub",
      id: v.hub.id,
      label: v.hub.label,
      description: v.hub.purpose,
      hubLabel: "Area",
      route: `/hub/${v.hub.id}`,
      icon: v.hub.icon,
      keywords: `${v.hub.label} area hub overview all`,
      status: "live",
    });
  }
  for (const f of featuresFor(session, true)) {
    const hub = hubById(f.hub);
    entries.push({
      kind: "feature",
      id: f.id,
      label: f.verb,
      description: f.description,
      hubLabel: hub?.label ?? "",
      route: f.route,
      icon: f.icon,
      keywords: `${f.label} ${f.keywords ?? ""} ${f.where ?? ""}`,
      status: f.status,
      goKey: f.primary !== false ? f.goKey : undefined,
    });
  }
  for (const j of journeysFor(session)) {
    const first = j.steps.find((s) => s.available) ?? j.steps[0];
    entries.push({
      kind: "journey",
      id: j.journey.id,
      label: j.journey.title,
      description: j.journey.summary,
      hubLabel: "Journey",
      route: first.where,
      icon: j.journey.icon,
      keywords: `journey guide how to steps ${j.journey.keywords ?? ""}`,
      status: "live",
    });
  }
  return entries;
}

/** The text the palette filters on for one entry. */
export const paletteValue = (e: PaletteEntry): string =>
  `${e.kind}:${e.id} ${e.label} ${e.description} ${e.hubLabel} ${e.keywords}`;

// ---------- feature view helpers (used by hub pages, the map and per-feature pages in part B)

export function relatedFor(feature: Feature, session: NavSession | undefined | null): Feature[] {
  return (feature.related ?? [])
    .map((id) => featureById(id))
    .filter((f): f is Feature => !!f && (f.kind === "public" || canSee(f, session)));
}

export function journeysOfFeature(featureId: string): Journey[] {
  return JOURNEYS.filter((j) => j.steps.some((s) => s.feature === featureId));
}

export const ROLE_LIST: readonly RoleKey[] = [
  "magnet_admin",
  "recruiter",
  "hiring_manager",
  "interviewer",
  "coordinator",
  "agency",
  "viewer",
];

/** The long-form text for a feature (who, tips, mistakes, data). Hub pages have none. */
export const detailOf = (id: string): FeatureDetail | undefined => DETAILS[id];

/** The roles that can open a feature, in the usual role order. */
export function rolesWhoCan(feature: Feature): RoleKey[] {
  return ROLE_LIST.filter((r) => hasAccess([r], feature.access));
}

/** Plain role names for a feature: "Magnet Admin, Recruiter". */
export function roleNamesWhoCan(feature: Feature): string[] {
  return rolesWhoCan(feature).map((r) => ROLE_NAMES[r]);
}

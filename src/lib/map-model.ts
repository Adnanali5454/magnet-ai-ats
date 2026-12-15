/**
 * The model behind the Magnet map (/map): hubs the person can open, their sections and features, and journeys.
 * "Show everything" is for Magnet Admins only: it adds the features their own role cannot open, marked with who can.
 */
import {
  FEATURES,
  HUBS,
  JOURNEYS,
  journeysFor,
  roleNamesWhoCan,
  canSee,
  type Feature,
  type HubDef,
  type JourneyView,
  type NavSession,
} from "./hubs";

export interface MapFeature {
  feature: Feature;
  accessible: boolean;
  /** role names that can open it (always filled; shown when greyed) */
  whoCan: string[];
}
export interface MapSection {
  title: string;
  features: MapFeature[];
}
export interface MapHub {
  hub: HubDef;
  sections: MapSection[];
  count: number;
}
export interface MapModel {
  hubs: MapHub[];
  journeys: JourneyView[];
  /** true when the person may use the Show everything switch */
  canShowAll: boolean;
}

export const isAdmin = (session: NavSession | undefined | null): boolean =>
  !!session?.user.roles.includes("magnet_admin");

/** One colour per hub, as oklch values that read on the white and navy surfaces. */
export const HUB_COLOURS: Record<string, string> = {
  today: "oklch(0.72 0.16 70)",
  hiring: "oklch(0.45 0.09 245)",
  talent: "oklch(0.58 0.11 190)",
  interviews: "oklch(0.52 0.15 295)",
  offers: "oklch(0.55 0.13 150)",
  sources: "oklch(0.58 0.13 240)",
  messages: "oklch(0.58 0.16 5)",
  insights: "oklch(0.48 0.14 270)",
  setup: "oklch(0.5 0.03 240)",
  help: "oklch(0.7 0.14 95)",
};

export function mapModelFor(session: NavSession | undefined | null, showAll = false): MapModel {
  const all = showAll && isAdmin(session);
  const out: MapHub[] = [];
  for (const hub of HUBS) {
    const feats = FEATURES.filter((f) => f.hub === hub.id && f.kind !== "public" && !f.hubPage);
    const sections: MapSection[] = [];
    for (const title of hub.sections) {
      const inSection = feats
        .filter((f) => f.section === title && (all || canSee(f, session)))
        .map((f) => ({ feature: f, accessible: canSee(f, session), whoCan: roleNamesWhoCan(f) }));
      if (inSection.length) sections.push({ title, features: inSection });
    }
    const count = sections.reduce((a, s) => a + s.features.length, 0);
    if (count === 0 && hub.id !== "help") continue;
    out.push({ hub, sections, count });
  }
  const journeys: JourneyView[] = all
    ? JOURNEYS.map((journey) => {
        const steps = journey.steps.map((s) => ({ ...s, available: true }));
        return { journey, steps, availableCount: steps.length };
      })
    : journeysFor(session);
  return { hubs: out, journeys, canShowAll: isAdmin(session) };
}

/** Words typed in the map search box matched against features (verb, label, description, keywords) and journeys. */
export function searchMap(
  model: MapModel,
  q: string,
): { features: MapFeature[]; journeys: JourneyView[] } {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return { features: [], journeys: [] };
  const hit = (hay: string) => words.every((w) => hay.toLowerCase().includes(w));
  const features = model.hubs
    .flatMap((h) => h.sections.flatMap((s) => s.features))
    .filter((m) =>
      hit(
        `${m.feature.verb} ${m.feature.label} ${m.feature.description} ${m.feature.keywords ?? ""} ${m.feature.where ?? ""}`,
      ),
    );
  const journeys = model.journeys.filter((j) =>
    hit(
      `${j.journey.title} ${j.journey.summary} ${j.journey.keywords ?? ""} ${j.steps.map((s) => s.title).join(" ")}`,
    ),
  );
  return { features, journeys };
}

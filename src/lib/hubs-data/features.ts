import { Compass } from "lucide-react";
import { HUBS } from "./hubs";
import type { Feature } from "./types";
import { step } from "./util";
import { TODAY_HIRING } from "./features-today-hiring";
import { TALENT } from "./features-talent";
import { INTERVIEWS_OFFERS } from "./features-interviews-offers";
import { SOURCES_MESSAGES } from "./features-sources-messages";
import { INSIGHTS_SETUP } from "./features-insights-setup";
import { PUBLIC } from "./features-public";
import { HELP_EXTRA } from "./features-help";
import { CAMPUS } from "./features-campus";

/** One landing page per hub (/hub/$hub), generated from the hub definition so every hub has a description and a journey too. */
const HUB_PAGES: Feature[] = HUBS.map((h) => ({
  id: `hub-${h.id}`,
  hub: h.id,
  section: h.sections[0],
  route: `/hub/${h.id}`,
  label: h.label,
  verb: `Open ${h.label}`,
  description: `${h.purpose} The page lists every action in this area with a short guide for each one.`,
  minutes: 1,
  icon: h.icon ?? Compass,
  access: "signed-in",
  status: "live",
  primary: false,
  hubPage: true,
  keywords: `${h.label} area overview hub all`,
  journey: [
    step(
      "Read the purpose",
      "The top of the page says what this area is for.",
      `/hub/${h.id}`,
      "Use it to check you are in the right place.",
    ),
    step(
      "Search this area",
      "Type in the box to filter the actions below.",
      `/hub/${h.id}`,
      "Try the thing you want to do, in your own words.",
    ),
    step(
      "Pick an action card",
      "Each card says what it does, how long it takes and opens the page.",
      `/hub/${h.id}`,
      "Cards you may not use are not shown.",
    ),
  ],
  tools: { rest: [], mcp: [], doc: "docs/NAVIGATION.md" },
}));

export const FEATURES: readonly Feature[] = [
  ...TODAY_HIRING,
  ...TALENT,
  ...INTERVIEWS_OFFERS,
  ...SOURCES_MESSAGES,
  ...INSIGHTS_SETUP,
  ...CAMPUS,
  ...PUBLIC,
  ...HELP_EXTRA,
  ...HUB_PAGES,
];

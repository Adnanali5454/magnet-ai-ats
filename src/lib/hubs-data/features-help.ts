import { BookA, Map as MapIcon, PlayCircle } from "lucide-react";
import type { Feature, FeatureDetail } from "./types";
import { step } from "./util";

/** The map, the welcome tour and the glossary (part B of the navigation work). */
export const HELP_EXTRA: Feature[] = [
  {
    id: "help-map",
    hub: "help",
    section: "Guides",
    route: "/map",
    covers: ["/feature"],
    primary: false,
    where: "Map button in the top bar, or Where is everything on any area page",
    label: "Map",
    verb: "Find anything on the map",
    description:
      "An interactive map of every area and action you can use, plus the step by step journeys that join them. Type what you want to do and it shows the way.",
    minutes: 2,
    icon: MapIcon,
    access: "signed-in",
    status: "live",
    keywords: "map where is everything find lost overview journey flowchart sitemap",
    related: ["help-journeys", "help-shortcuts", "help-tour"],
    journey: [
      step(
        "Open the map",
        "Press the map button in the top bar.",
        "/map",
        "Ctrl K then type map does the same.",
      ),
      step(
        "Open an area",
        "Click a coloured area to see its sections and actions.",
        "/map",
        "Hover or focus an action to read what it does.",
      ),
      step(
        "Start a journey",
        "Switch to Journeys and press Start on one.",
        "/map",
        "A small pill follows you from page to page with the next step.",
      ),
    ],
    tools: { rest: [], mcp: [], doc: "docs/NAVIGATION.md" },
  },
  {
    id: "help-tour",
    hub: "help",
    section: "Guides",
    route: "/hub/help",
    primary: false,
    where: "Replay tour button on the Help page",
    label: "Welcome tour",
    verb: "Replay the welcome tour",
    description:
      "A short tour of the sidebar, the search box, the map and your Needs me list. It shows once for each person and can be replayed here at any time.",
    minutes: 1,
    icon: PlayCircle,
    access: "signed-in",
    status: "live",
    keywords: "tour welcome onboarding replay intro walkthrough first time",
    related: ["help-map", "help-journeys"],
    journey: [
      step(
        "Open Help",
        "Go to the Help area from the footer of the sidebar.",
        "/hub/help",
        "The tour never blocks the page and Esc skips it.",
      ),
      step(
        "Press Replay tour",
        "The tour starts on Home.",
        "/hub/help",
        "It has four stops and takes about a minute.",
      ),
      step(
        "Use what you saw",
        "Try the search box or open the map.",
        "/map",
        "Ctrl K opens search from anywhere.",
      ),
    ],
    tools: { rest: [], mcp: [], doc: "docs/NAVIGATION.md" },
  },
  {
    id: "help-glossary",
    hub: "help",
    section: "Guides",
    route: "/hub/help",
    primary: false,
    where: "Glossary at the bottom of the Help page",
    label: "Glossary",
    verb: "Look up a Magnet word",
    description:
      "Plain meanings for the words Magnet uses, such as rubric, knock-out, blind mode, rediscovery, scorecard and intake batch.",
    minutes: 2,
    icon: BookA,
    access: "signed-in",
    status: "live",
    keywords:
      "glossary words terms meaning dictionary rubric knock-out blind mode rediscovery scorecard intake batch",
    related: ["help-journeys", "help-map"],
    journey: [
      step("Open Help", "Go to the Help area.", "/hub/help", "Ctrl K then type glossary."),
      step(
        "Find the word",
        "Scroll to the Glossary or use the browser find.",
        "/hub/help",
        "Words are in alphabetical order.",
      ),
      step(
        "Open the feature",
        "Each word links to the feature that uses it.",
        "/map",
        "The map shows where it lives.",
      ),
    ],
    tools: { rest: [], mcp: [], doc: "docs/NAVIGATION.md" },
  },
];

export const HELP_DETAILS: Record<string, FeatureDetail> = {
  "help-map": {
    who: "Anyone who is signed in, especially new people who ask where something is. Every role can open it and it only shows what your role may use. Magnet Admins also get a Show everything switch.",
    tips: [
      "Type in the search box at the top of the map in your own words, for example book interview, and both actions and journeys that match appear.",
      "Hover or tab to an action to read what it does, who it is for, how long it takes and where it lives. Press Details on the card for the full page.",
      "Ctrl or Cmd click an action to open it in a new tab and keep your place on the map.",
      "Press Esc to fold an open area back into the ring.",
    ],
    mistakes: [
      "Looking for an action your role cannot open. It is left off the map on purpose. A Magnet Admin can switch on Show everything to see who can use it.",
      "Starting a second journey while one is running. The pill switches to the new one and the old progress is replaced.",
    ],
    creates: ["Your journey progress, kept only in this browser (nothing is saved on the server)"],
    reads: ["The feature registry for your role", "Live counts for the amber numbers on areas"],
    shortcuts: [{ keys: "Esc", what: "Fold an open area back into the ring" }],
  },
  "help-tour": {
    who: "Every signed-in person sees the tour once on their first visit to Home. Anyone can replay it from Help. It is the same for every role.",
    tips: [
      "Press Esc or Skip tour at any stop to leave. It will not appear again by itself.",
      "Use Next and Back to move between the four stops; stops for things you cannot see on a small screen are left out.",
      "Replay it after a new feature arrives to see where the map and search are.",
    ],
    mistakes: [
      "Clearing your browser data and thinking the tour is broken when it returns. The seen flag lives in your browser, so a new browser shows it once more.",
      "Starting the tour from a page other than Home and expecting the Needs me stop. Replay always opens Home first.",
    ],
    creates: ["A flag in this browser saying you have seen the tour"],
    reads: ["The page layout, to place each stop next to the right button"],
  },
  "help-glossary": {
    who: "Anyone who meets a Magnet word they do not know. Open to every signed-in role.",
    tips: [
      "Words are listed in alphabetical order; each one says in a sentence what it means and which feature uses it.",
      "Press Ctrl F in the browser and type the word to jump to it.",
      "Every entry links to the feature page, which has the step by step guide.",
    ],
    mistakes: [
      "Treating a glossary word as a setting. The glossary only explains; changes are made on the feature page it links to.",
      "Reading blind mode as a privacy lock for the whole system. It only hides identity details on screening screens until a person chooses to reveal them.",
    ],
    creates: ["Nothing"],
    reads: ["The glossary text and the feature registry"],
  },
};

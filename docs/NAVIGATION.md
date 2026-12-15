# Navigation, hubs and journeys

One registry drives everything: `src/lib/hubs.ts` (types and helpers) with data in `src/lib/hubs-data/` (`hubs.ts`, `features-*.ts`, `journeys.ts`).
The sidebar, the phone bottom bar, the hub pages (`/hub/$hub`), the command palette (Ctrl or Cmd K), breadcrumbs and the "coming soon"
page all read it. `src/lib/nav.ts` is the old flat list; it is kept only so
the test can prove old URLs did not change.

## Rule: every new page is registered in the same change
Add a feature to `src/lib/hubs-data/features-*.ts` with: `id`, `hub`, `section`, `route` (a real route), `label`, `verb`, a
`description` of 8 or more words (what it does and when to use it), `icon`, `access` (a capability from `src/lib/roles.ts`, a list
of them meaning any one, or `"signed-in"`; never wider than the page itself allows), `status` (`live` or `soon` plus `phase`), a
`journey` of 3 to 7 steps (`title`, `what`, `where`, `tip`), `related` ids and `tools` (REST resources and MCP tool names from
`docs/mcp-tools`). Detail pages use `covers: ["/jobs"]`. A tab or part of a page is a secondary feature: `primary: false` plus
`where`. Public pages use `kind: "public"` (no sidebar entry). `tests/ui/nav_registry.test.ts` fails if a route file under
`src/routes` is not covered, or any rule above is broken.

## Hubs (sidebar rows)
Needs me (pinned: Home, Tasks, amber total), Hiring, Talent, Interviews and tests, Offers and onboarding, Sources and forms, Messages
and automation, Insights; Setup and Help sit in the sidebar footer as two buttons. Limits: 8 rows for Magnet Admin, Recruiter, Hiring
Manager and Coordinator; 6 for Interviewer, Agency and Viewer. If a role has more areas than rows, the last ones share one "More"
row (every page stays reachable). Areas with nothing visible are left out. A row expands in place; the area you are in opens by
itself; exactly one link is `aria-current`. Esc closes an open area and returns focus to its row. A narrow icon mode is saved in
`localStorage`. Phones get the drawer plus a bottom bar (Needs me and the first three areas).

## Helpers (`src/lib/hubs.ts`)
`hubsFor(session)`, `sidebarFor(session)`, `journeysFor(session)` (each step marked available), `findFeature(path)`,
`featuresFor(session, all?)`, `paletteEntriesFor(session)`, `currentFeature(session, path)`, `hubNeeds`, `needsMeTotal`,
`relatedFor`, `journeysOfFeature`. Counts come from `GET /api/home` (`useHomeCounts`). `session` only needs `{ user: { roles } }`.

## Visibility
Reuses `can()` from `src/lib/roles.ts`. The sidebar used to show every item to everyone; now it shows what the role may open. The
server still re-checks everything. Pages kept for every role that could use them are asserted in the test (`OLD_ACCESS`).

## Hub pages and palette
`/hub/<id>`: purpose, a search box limited to the area, a "Start here" strip of journeys, action cards by section (verb title,
description, minutes, live counts, "Coming soon" where honest, "Find it" for tabs) and public pages. The palette lists areas, every
feature with its description and hub, and journeys; words must all appear (title, description, keywords), so "score resumes" and
"book interview" work.

## For part B (map, per-feature strip, detail pages, Home cards)
Consume `FEATURES`, `JOURNEYS`, `featureById`, `relatedFor`, `journeysOfFeature`, `journeysFor`. Each feature carries `journey`,
`related`, `tools` and `status`.

## Part B: map, journey pill, strip, detail pages, Home

- **Map** `/map` (`src/components/map/`, model in `src/lib/map-model.ts`): a ring of areas, opened in place into sections and features with hover cards; Journeys tab with numbered flowcharts and a Start button; search; Show everything for Magnet Admins (greyed features show who can open them); a vertical tree on phones. Lazy loaded.
- **Journey pill** (`JourneyPill.tsx`, logic in `src/lib/journey-progress.ts`): follows the person across pages, per person in localStorage, moves on when a later step page opens, dismissed with the X or Esc.
- **Journey strip** (`src/components/feature/FeatureStrip.tsx`, logic in `src/lib/strip.ts`): mounted once in `AppShell`; finds the feature from the route, hidden for coming soon features, Home, hubs, the map and detail pages. Publishes its height as `--strip-h` for full-height layouts.
- **Detail view** `/feature/$id` and the drawer behind the strip's Details button: generated from the registry plus `src/lib/hubs-data/details*.ts` (who, tips, mistakes, data created and read, shortcuts).
- **Home** shows a journey card per role with progress from real counts (`src/lib/home-journeys.ts`, totals from `GET /api/home` `progress`), a welcome tour (`src/components/tour/`, replay from Help) and, on Help, the glossary (`src/lib/glossary.ts`).
- **New page rule**: add the feature to `src/lib/hubs-data/` AND a `FeatureDetail` entry (who, 3+ tips, 2+ mistakes, data) in a `details*.ts` file; `tests/ui/journeys.test.ts` fails otherwise. `EmptyState` takes `feature="id"` to teach step 1.

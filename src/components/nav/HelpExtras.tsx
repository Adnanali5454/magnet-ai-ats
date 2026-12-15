import { Link } from "@tanstack/react-router";
import { BookA, Keyboard, Map as MapIcon, PlayCircle } from "lucide-react";
import { FEATURES } from "@/lib/hubs";
import { GLOSSARY } from "@/lib/glossary";

const SHORTCUTS: [string, string][] = [
  ["Ctrl K or Cmd K", "Search or jump to anything"],
  ["/", "Open search"],
  ["?", "Show the shortcut list"],
  ["g then a letter", "Go to a page (the letter is on the sidebar row)"],
  ["Esc", "Close a window, the journey pill or the map area"],
];

/** The extra parts of the Help page: where is everything, replay the tour, shortcuts, documents and the glossary. */
export function HelpExtras() {
  const docs = [
    ...new Set(FEATURES.map((f) => f.tools.doc).filter((d): d is string => !!d)),
  ].sort();
  return (
    <div className="space-y-8">
      <section aria-labelledby="help-find" className="grid gap-3 sm:grid-cols-2">
        <h2 id="help-find" className="sr-only">
          Find your way
        </h2>
        <Link to="/map" className="surface-card hover-lift flex items-center gap-4 p-4">
          <span className="grid size-11 place-items-center rounded-xl bg-primary text-primary-foreground">
            <MapIcon className="size-5" aria-hidden="true" />
          </span>
          <span>
            <span className="block font-display text-base font-bold">Where is everything?</span>
            <span className="text-sm text-muted-foreground">
              Open the map of every area and action.
            </span>
          </span>
        </Link>
        <button
          type="button"
          onClick={() => window.dispatchEvent(new CustomEvent("magnet:tour-start"))}
          className="surface-card hover-lift flex items-center gap-4 p-4 text-left"
        >
          <span className="grid size-11 place-items-center rounded-xl bg-accent text-primary-text">
            <PlayCircle className="size-5" aria-hidden="true" />
          </span>
          <span>
            <span className="block font-display text-base font-bold">Replay tour</span>
            <span className="text-sm text-muted-foreground">
              Four short stops: sidebar, search, map, Needs me.
            </span>
          </span>
        </button>
      </section>

      <section aria-labelledby="help-keys">
        <h2 id="help-keys" className="mb-3 flex items-center gap-2 text-eyebrow">
          <Keyboard className="size-4" aria-hidden="true" /> Keyboard shortcuts
        </h2>
        <ul className="surface-card divide-y">
          {SHORTCUTS.map(([k, w]) => (
            <li key={k} className="flex items-center gap-4 px-4 py-2.5 text-sm">
              <kbd className="w-40 shrink-0 rounded border bg-muted px-1.5 py-0.5 text-xs">{k}</kbd>
              <span>{w}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-muted-foreground">
          Pages add their own keys, such as E on the pipeline board. Each feature page lists them.
        </p>
      </section>

      <section aria-labelledby="help-docs">
        <h2 id="help-docs" className="mb-1 text-eyebrow">
          Guide index
        </h2>
        <p className="mb-3 text-sm text-muted-foreground">
          Every feature has its own page with steps, tips and mistakes. The written guides behind
          them live in the product docs folder for your admin and developers.
        </p>
        <ul className="flex flex-wrap gap-2">
          {docs.map((d) => (
            <li key={d}>
              <code className="rounded-lg border bg-card px-2 py-1 text-xs">{d}</code>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="help-glossary">
        <h2 id="help-glossary" className="mb-3 flex items-center gap-2 text-eyebrow">
          <BookA className="size-4" aria-hidden="true" /> Glossary
        </h2>
        <dl className="grid gap-3 sm:grid-cols-2" data-testid="glossary">
          {GLOSSARY.map((g) => (
            <div key={g.term} className="surface-card p-4">
              <dt className="font-display text-sm font-bold">{g.term}</dt>
              <dd className="mt-1 text-sm text-muted-foreground">{g.meaning}</dd>
              <Link
                to="/feature/$id"
                params={{ id: g.feature }}
                className="mt-2 inline-block text-xs font-bold text-primary-text hover:underline"
              >
                Read how it works
              </Link>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}

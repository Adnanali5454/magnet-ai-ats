import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { ChevronDown, Compass, Eye, Map as MapIcon, Route, Search, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { Skeleton } from "@/components/ui/skeleton";
import { useHomeCounts } from "@/components/nav/useHomeCounts";
import { hubNeeds, type HubView } from "@/lib/hubs";
import { HUB_COLOURS, mapModelFor, searchMap, type MapHub } from "@/lib/map-model";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { FeatureNode } from "./FeatureNode";
import { JourneyBoard } from "./JourneyBoard";
import { useJourneyProgress } from "./useJourney";

const useIsDesktop = (): boolean | null => {
  const [v, setV] = useState<boolean | null>(null);
  useEffect(() => {
    const m = window.matchMedia("(min-width: 768px)");
    const set = () => setV(m.matches);
    set();
    m.addEventListener("change", set);
    return () => m.removeEventListener("change", set);
  }, []);
  return v;
};

const colourOf = (id: string) => HUB_COLOURS[id] ?? "var(--primary-text)";

function HubBadge({ n }: { n: number }) {
  if (!n) return null;
  return (
    <span className="rounded-full bg-pole px-1.5 text-[0.65rem] font-bold text-pole-foreground">
      {n}
    </span>
  );
}

function Sections({ h, align }: { h: MapHub; align?: "left" | "right" }) {
  const colour = colourOf(h.hub.id);
  return (
    <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
      {h.sections.map((s) => (
        <section key={s.title} aria-label={s.title}>
          <h3 className="mb-2 flex items-center gap-2 text-eyebrow">
            <span
              className="size-2 rounded-full"
              style={{ background: colour }}
              aria-hidden="true"
            />
            {s.title}
          </h3>
          <ul className="space-y-1.5">
            {s.features.map((m) => (
              <li key={m.feature.id}>
                <FeatureNode item={m} colour={colour} align={align} />
              </li>
            ))}
          </ul>
        </section>
      ))}
      {h.sections.length === 0 && (
        <p className="text-sm text-muted-foreground">Nothing here is open to your role.</p>
      )}
    </div>
  );
}

/** Desktop: a centre node and one coloured node per area on a ring. Opening one moves the others to a rail and shows its branches. */
function Radial({
  hubs,
  open,
  onOpen,
  needs,
}: {
  hubs: MapHub[];
  open: string | null;
  onOpen: (id: string | null) => void;
  needs: (id: string) => number;
}) {
  const n = hubs.length;
  const pos = (i: number) => {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
    return { x: 50 + 38 * Math.cos(a), y: 50 + 38 * Math.sin(a) };
  };
  const active = hubs.find((h) => h.hub.id === open);

  if (active) {
    return (
      <div className="grid gap-5 lg:grid-cols-[13rem_1fr]" data-testid="map-open">
        <nav
          aria-label="Areas"
          className="flex gap-2 overflow-x-auto lg:flex-col lg:overflow-visible"
        >
          <button
            type="button"
            onClick={() => onOpen(null)}
            className="flex shrink-0 items-center gap-2 rounded-xl border border-dashed px-3 py-2 text-sm font-semibold text-muted-foreground hover:bg-muted"
          >
            <ChevronDown className="size-4 rotate-90" aria-hidden="true" /> All areas
          </button>
          {hubs.map((h) => {
            const I = h.hub.icon;
            const on = h.hub.id === open;
            return (
              <button
                key={h.hub.id}
                type="button"
                aria-expanded={on}
                onClick={() => onOpen(on ? null : h.hub.id)}
                className={cn(
                  "flex shrink-0 items-center gap-2 rounded-xl border px-3 py-2 text-left text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  on ? "text-white shadow-md" : "bg-card hover:bg-muted",
                )}
                style={
                  on
                    ? { background: colourOf(h.hub.id), borderColor: colourOf(h.hub.id) }
                    : undefined
                }
              >
                <I className="size-4" aria-hidden="true" /> {h.hub.label}
                <HubBadge n={needs(h.hub.id)} />
              </button>
            );
          })}
        </nav>
        <div
          className="rounded-2xl border-2 bg-card/60 p-4 sm:p-5 motion-safe:animate-in motion-safe:fade-in-0"
          style={{ borderColor: colourOf(active.hub.id) }}
        >
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <span
              className="grid size-10 place-items-center rounded-xl text-white"
              style={{ background: colourOf(active.hub.id) }}
            >
              <active.hub.icon className="size-5" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="font-display text-lg font-bold">{active.hub.label}</h2>
              <p className="text-sm text-muted-foreground">{active.hub.purpose}</p>
            </div>
            <Link
              to="/hub/$hub"
              params={{ hub: active.hub.id }}
              className="text-sm font-bold text-primary-text hover:underline"
            >
              Open the {active.hub.label} page
            </Link>
          </div>
          <Sections h={active} />
        </div>
      </div>
    );
  }

  return (
    <div className="relative mx-auto aspect-[16/10] w-full max-w-5xl" data-testid="map-radial">
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="absolute inset-0 size-full"
        aria-hidden="true"
      >
        {hubs.map((h, i) => {
          const p = pos(i);
          return (
            <line
              key={h.hub.id}
              x1="50"
              y1="50"
              x2={p.x}
              y2={p.y}
              stroke={colourOf(h.hub.id)}
              strokeWidth="2"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
              opacity="0.45"
            />
          );
        })}
      </svg>
      <div className="absolute left-1/2 top-1/2 grid size-28 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-sidebar p-3 text-center text-sidebar-foreground shadow-xl">
        <span>
          <MapIcon className="mx-auto size-6 text-primary" aria-hidden="true" />
          <span className="mt-1 block font-display text-sm font-bold leading-tight">Magnet</span>
          <span className="block text-[0.6rem] opacity-70">Pick an area</span>
        </span>
      </div>
      {hubs.map((h, i) => {
        const p = pos(i);
        const I = h.hub.icon;
        const c = colourOf(h.hub.id);
        return (
          <button
            key={h.hub.id}
            type="button"
            aria-expanded={false}
            aria-label={`${h.hub.label}, ${h.count} actions`}
            onClick={() => onOpen(h.hub.id)}
            style={{ left: `${p.x}%`, top: `${p.y}%`, borderColor: c }}
            className="group absolute flex w-[9.5rem] -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1 rounded-2xl border-2 bg-card p-3 text-center shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring motion-safe:transition-transform hover:z-10 motion-safe:hover:scale-105"
          >
            <span
              className="grid size-10 place-items-center rounded-xl text-white"
              style={{ background: c }}
            >
              <I className="size-5" aria-hidden="true" />
            </span>
            <span className="font-display text-sm font-bold leading-tight">{h.hub.label}</span>
            <span className="text-[0.65rem] text-muted-foreground">{h.count} things to do</span>
            {needs(h.hub.id) > 0 && (
              <span className="absolute -right-2 -top-2">
                <HubBadge n={needs(h.hub.id)} />
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** Phone: a vertical tree. Each area opens in place into sections and features. */
function Tree({
  hubs,
  open,
  onOpen,
  needs,
}: {
  hubs: MapHub[];
  open: string | null;
  onOpen: (id: string | null) => void;
  needs: (id: string) => number;
}) {
  return (
    <ul className="relative space-y-2 border-l-2 border-border pl-4" data-testid="map-tree">
      {hubs.map((h) => {
        const I = h.hub.icon;
        const on = h.hub.id === open;
        const c = colourOf(h.hub.id);
        return (
          <li key={h.hub.id} className="relative">
            <span className="absolute -left-4 top-6 h-0.5 w-4 bg-border" aria-hidden="true" />
            <button
              type="button"
              aria-expanded={on}
              onClick={() => onOpen(on ? null : h.hub.id)}
              className="flex w-full items-center gap-3 rounded-xl border-2 bg-card p-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
              style={{ borderColor: c }}
            >
              <span
                className="grid size-9 shrink-0 place-items-center rounded-lg text-white"
                style={{ background: c }}
              >
                <I className="size-5" aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-display text-sm font-bold">{h.hub.label}</span>
                <span className="block text-xs text-muted-foreground">{h.count} things to do</span>
              </span>
              <HubBadge n={needs(h.hub.id)} />
              <ChevronDown
                className={cn("size-4 motion-safe:transition-transform", on && "rotate-180")}
                aria-hidden="true"
              />
            </button>
            {on && (
              <div className="ml-3 mt-3 space-y-4 border-l-2 pl-3" style={{ borderColor: c }}>
                {h.sections.map((s) => (
                  <section key={s.title} aria-label={s.title}>
                    <h3 className="mb-1.5 text-eyebrow">{s.title}</h3>
                    <ul className="space-y-1.5">
                      {s.features.map((m) => (
                        <li key={m.feature.id}>
                          <FeatureNode item={m} colour={c} />
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export default function MapPage() {
  const { data: session } = useSession();
  const search = useSearch({ from: "/_app/map" });
  const navigate = useNavigate();
  const counts = useHomeCounts();
  const desktop = useIsDesktop();
  const [q, setQ] = useState("");
  const [showAll, setShowAll] = useState(false);
  const tab = search.tab === "journeys" ? "journeys" : "map";
  const open = search.hub ?? null;
  const progress = useJourneyProgress(session?.user.id);

  const model = useMemo(() => mapModelFor(session, showAll), [session, showAll]);
  const found = useMemo(() => searchMap(model, q), [model, q]);

  // Esc folds an open area back into the ring.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && open && !document.querySelector('[role="dialog"]')) {
        navigate({
          to: "/map",
          search: (s: Record<string, unknown>) => ({ ...s, hub: undefined }) as never,
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, navigate]);

  if (!session) return <Skeleton className="h-96 w-full" />;

  const setTab = (t: "map" | "journeys") =>
    navigate({
      to: "/map",
      search: { tab: t === "journeys" ? "journeys" : undefined, hub: undefined },
    });
  const setOpen = (id: string | null) =>
    navigate({ to: "/map", search: { tab: undefined, hub: id ?? undefined }, replace: true });
  const needs = (id: string) => {
    const h = model.hubs.find((x) => x.hub.id === id);
    if (!h || !counts) return 0;
    return hubNeeds(
      {
        hub: h.hub,
        sections: [],
        features: h.sections.flatMap((s) => s.features.map((m) => m.feature)),
        rows: [],
      } as HubView,
      counts,
    );
  };
  const searching = q.trim().length > 0;

  return (
    <>
      <PageHeader
        title="Where is everything?"
        description="Every area and action in Magnet, and the step by step journeys that join them. Click an area to open it."
        crumbs={[{ label: "Home", to: "/" }, { label: "Map" }]}
      />

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div
          role="tablist"
          aria-label="Map views"
          className="inline-flex rounded-xl border bg-card p-1"
        >
          {(
            [
              ["map", "Map", Compass],
              ["journeys", "Journeys", Route],
            ] as const
          ).map(([id, label, I]) => (
            <button
              key={id}
              role="tab"
              type="button"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={cn(
                "inline-flex h-9 items-center gap-2 rounded-lg px-4 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring",
                tab === id
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-muted",
              )}
            >
              <I className="size-4" aria-hidden="true" /> {label}
            </button>
          ))}
        </div>
        <div className="relative min-w-[14rem] max-w-md flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Type what you want to do"
            aria-label="Search the map"
            className="h-10 w-full rounded-xl border border-input bg-card pl-9 pr-8 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          {searching && (
            <button
              type="button"
              onClick={() => setQ("")}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-md hover:bg-muted"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
        {model.canShowAll && (
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-semibold">
            <input
              type="checkbox"
              checked={showAll}
              onChange={(e) => setShowAll(e.target.checked)}
              className="size-4 accent-[var(--primary)]"
            />
            <Eye className="size-4" aria-hidden="true" /> Show everything
          </label>
        )}
      </div>

      {searching ? (
        <div className="space-y-6" data-testid="map-results">
          <section aria-label="Actions that match">
            <h2 className="mb-2 text-eyebrow">Actions ({found.features.length})</h2>
            {found.features.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Nothing matches. Try fewer or different words.
              </p>
            ) : (
              <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                {found.features.map((m) => (
                  <li key={m.feature.id}>
                    <FeatureNode item={m} colour={colourOf(m.feature.hub)} />
                  </li>
                ))}
              </ul>
            )}
          </section>
          {found.journeys.length > 0 && (
            <section aria-label="Journeys that match">
              <h2 className="mb-2 text-eyebrow">Journeys ({found.journeys.length})</h2>
              <JourneyBoard items={found.journeys} userId={session.user.id} progress={progress} />
            </section>
          )}
        </div>
      ) : tab === "journeys" ? (
        <JourneyBoard items={model.journeys} userId={session.user.id} progress={progress} />
      ) : desktop === null ? (
        <Skeleton className="h-96 w-full" />
      ) : desktop ? (
        <Radial hubs={model.hubs} open={open} onOpen={setOpen} needs={needs} />
      ) : (
        <Tree hubs={model.hubs} open={open} onOpen={setOpen} needs={needs} />
      )}
    </>
  );
}

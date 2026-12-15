import { Link } from "@tanstack/react-router";
import {
  ArrowRight,
  Clock,
  Keyboard,
  Lock,
  Map as MapIcon,
  Search as SearchIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { EmptyState } from "@/components/shell/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  FEATURES,
  hubById,
  hubFor,
  journeysFor,
  type Feature,
  type HomeCounts,
  type JourneyView,
} from "@/lib/hubs";
import { useSession } from "@/lib/session";
import { useHomeCounts } from "./useHomeCounts";
import { HelpExtras } from "./HelpExtras";

function matches(f: Feature, q: string): boolean {
  if (!q) return true;
  const hay =
    `${f.verb} ${f.label} ${f.description} ${f.keywords ?? ""} ${f.where ?? ""}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

function CountChip({ f, counts }: { f: Feature; counts: HomeCounts | undefined }) {
  if (f.needs && counts) {
    const n = counts[f.needs] ?? 0;
    if (n > 0) return <Badge variant="pole">{n} need you</Badge>;
  }
  if (f.stat && counts && counts[f.stat] !== undefined) {
    const label = f.stat === "jobsOpen" ? "open" : f.stat === "candidates" ? "people" : "waiting";
    return (
      <Badge variant="muted">
        {counts[f.stat]} {label}
      </Badge>
    );
  }
  return null;
}

function ActionCard({ f, counts }: { f: Feature; counts: HomeCounts | undefined }) {
  const Icon = f.icon;
  return (
    <li>
      <Link
        to={f.route}
        className="surface-card hover-lift flex h-full flex-col gap-2 p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="flex items-start justify-between gap-2">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent text-primary-text">
            <Icon className="size-5" aria-hidden="true" />
          </span>
          <div className="flex flex-wrap justify-end gap-1.5">
            {f.status === "soon" && <Badge variant="muted">Coming soon</Badge>}
            <CountChip f={f} counts={counts} />
          </div>
        </div>
        <h3 className="font-display text-base font-bold leading-snug">{f.verb}</h3>
        <p className="text-sm text-muted-foreground">{f.description}</p>
        {f.where && (
          <p className="text-xs text-muted-foreground">
            <span className="font-semibold text-foreground">Find it:</span> {f.where}
          </p>
        )}
        <div className="mt-auto flex items-center gap-3 pt-2 text-xs text-muted-foreground">
          {f.minutes && (
            <span className="inline-flex items-center gap-1">
              <Clock className="size-3.5" aria-hidden="true" /> About {f.minutes} min
            </span>
          )}
          <span className="ml-auto inline-flex items-center gap-1 font-semibold text-primary-text">
            Open <ArrowRight className="size-3.5" aria-hidden="true" />
          </span>
        </div>
      </Link>
    </li>
  );
}

function JourneyStrip({ items, all }: { items: JourneyView[]; all?: boolean }) {
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="start-here" className="mb-8">
      <h2 id="start-here" className="mb-3 text-eyebrow">
        {all ? "Step by step guides" : "Start here"}
      </h2>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {items.map(({ journey, steps, availableCount }) => {
          const first = steps.find((s) => s.available) ?? steps[0];
          const Icon = journey.icon;
          return (
            <li key={journey.id}>
              <Link
                to={first.where}
                className="surface-card hover-lift flex h-full flex-col gap-2 border-l-4 border-l-primary p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="flex items-center gap-2">
                  <Icon className="size-5 text-primary-text" aria-hidden="true" />
                  <h3 className="font-display text-base font-bold leading-snug">{journey.title}</h3>
                </div>
                <p className="text-sm text-muted-foreground">{journey.summary}</p>
                <ol className="mt-1 space-y-1 text-xs text-muted-foreground">
                  {steps.slice(0, 4).map((s, i) => (
                    <li key={s.title} className={s.available ? "" : "opacity-50"}>
                      {i + 1}. {s.title}
                    </li>
                  ))}
                  {steps.length > 4 && <li>and {steps.length - 4} more</li>}
                </ol>
                <div className="mt-auto flex items-center gap-2 pt-2 text-xs text-muted-foreground">
                  <Clock className="size-3.5" aria-hidden="true" /> About {journey.minutes} min
                  <span>
                    {availableCount} of {steps.length} steps are yours
                  </span>
                </div>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function HubPage({ hubId }: { hubId: string }) {
  const { data: session } = useSession();
  const counts = useHomeCounts();
  const [q, setQ] = useState("");
  const def = hubById(hubId);
  const view = session ? hubFor(session, hubId) : undefined;
  const journeys = useMemo(() => {
    if (!session || !def) return [];
    const all = journeysFor(session);
    if (def.id === "help") return all;
    const mine = new Set((view?.features ?? []).map((f) => f.id));
    return all.filter((j) => j.journey.steps.some((s) => s.feature && mine.has(s.feature)));
  }, [session, def, view]);

  if (!def) {
    return (
      <>
        <PageHeader
          title="Not found"
          description="There is no area with that name."
          crumbs={[{ label: "Home", to: "/" }, { label: "Not found" }]}
        />
        <EmptyState
          icon={SearchIcon}
          title="No such area"
          description="Use the menu or press Ctrl K to find what you need."
        />
      </>
    );
  }
  if (!session) return <Skeleton className="h-64 w-full" />;
  if (!view) {
    return (
      <>
        <PageHeader
          title={def.label}
          description={def.purpose}
          crumbs={[{ label: "Home", to: "/" }, { label: def.label }]}
        />
        <EmptyState
          icon={Lock}
          title="Nothing here is open to your role"
          description="Your role does not include anything in this area. Ask a Magnet Admin if you think it should."
        />
      </>
    );
  }

  const publicHere = FEATURES.filter((f) => f.kind === "public" && f.hub === def.id);
  const sections = view.sections
    .map((s) => ({ ...s, features: s.features.filter((f) => matches(f, q)) }))
    .filter((s) => s.features.length > 0);
  const isHelp = def.id === "help";

  return (
    <>
      <PageHeader
        title={def.label}
        description={def.purpose}
        crumbs={[{ label: "Home", to: "/" }, { label: def.label }]}
        actions={
          isHelp ? (
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent("magnet:shortcuts-open"))}
              className="inline-flex h-10 items-center gap-2 rounded-xl border bg-card px-4 text-sm font-semibold hover:bg-muted"
            >
              <Keyboard className="size-4" aria-hidden="true" /> Keyboard shortcuts
            </button>
          ) : undefined
        }
      />

      <div className="relative mb-6 max-w-lg">
        <SearchIcon
          className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={`Search ${def.label}, for example "${EXAMPLES[def.id] ?? "what you want to do"}"`}
          aria-label={`Search in ${def.label}`}
          className="h-11 w-full rounded-xl border border-input bg-card pl-9 pr-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>

      {!q && <JourneyStrip items={isHelp ? journeys : journeys.slice(0, 6)} all={isHelp} />}

      {sections.length === 0 && (
        <EmptyState
          icon={SearchIcon}
          title="Nothing matches"
          description="Try fewer or different words, or press Ctrl K to search all of Magnet."
        />
      )}

      {sections.map((s) => (
        <section key={s.title} aria-labelledby={`sec-${s.title}`} className="mb-8">
          <h2 id={`sec-${s.title}`} className="mb-3 text-eyebrow">
            {s.title}
          </h2>
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {s.features.map((f) => (
              <ActionCard key={f.id} f={f} counts={counts} />
            ))}
          </ul>
        </section>
      ))}

      {!q && isHelp && <HelpExtras />}

      {!q && publicHere.length > 0 && (
        <section aria-labelledby="public-pages" className="mb-8">
          <h2 id="public-pages" className="mb-1 text-eyebrow">
            What candidates and outside people see
          </h2>
          <p className="mb-3 text-sm text-muted-foreground">
            These pages open from a link and need no sign-in.
          </p>
          <ul className="grid gap-3 sm:grid-cols-2">
            {publicHere.map((f) => (
              <li key={f.id} className="surface-card flex items-start gap-3 p-4">
                <f.icon className="mt-0.5 size-5 shrink-0 text-primary-text" aria-hidden="true" />
                <div>
                  <h3 className="text-sm font-bold">{f.verb}</h3>
                  <p className="text-sm text-muted-foreground">{f.description}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="mt-6 border-t pt-4 text-sm">
        <Link
          to="/map"
          className="inline-flex items-center gap-2 font-semibold text-primary-text hover:underline"
        >
          <MapIcon className="size-4" aria-hidden="true" /> Where is everything? Open the map
        </Link>
      </p>
    </>
  );
}

const EXAMPLES: Record<string, string> = {
  hiring: "open a role",
  talent: "score resumes",
  interviews: "book interview",
  offers: "send offer",
  sources: "tracked link",
  messages: "reply on whatsapp",
  insights: "time to hire",
  setup: "connect hris hr",
  help: "campus drive",
  today: "tasks",
};

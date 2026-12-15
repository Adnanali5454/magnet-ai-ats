import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Search as SearchIcon, SlidersHorizontal, Users } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Select } from "@/components/ats/ui";
import { ResultRow } from "@/components/search/ResultRow";
import { EmptyState } from "@/components/shell/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { app, qs } from "@/lib/app-api";
import type { Pool } from "@/lib/ats-types";
import { DEFAULT_SOURCES } from "@/lib/ats";
import type { SearchResponse } from "@/lib/search-types";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/search")({
  validateSearch: (s: Record<string, unknown>) => ({ q: typeof s.q === "string" ? s.q : "" }),
  component: SearchPage,
});

function useDebounced<T>(v: T, ms = 250) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}
const typing = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
};

function SearchPage() {
  const { q: initial } = Route.useSearch();
  const navigate = useNavigate();
  const { data: session } = useSession();
  const internal = (session?.user.roles ?? []).some((r) => r !== "interviewer" && r !== "agency");
  const [q, setQ] = useState(initial);
  const [mode, setMode] = useState<"hybrid" | "semantic" | "keyword">("hybrid");
  const [city, setCity] = useState("");
  const [skills, setSkills] = useState("");
  const [notice, setNotice] = useState("");
  const [expMin, setExpMin] = useState("");
  const [expMax, setExpMax] = useState("");
  const [source, setSource] = useState("");
  const [stage, setStage] = useState("");
  const [pool, setPool] = useState("");
  const [consent, setConsent] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [cursor, setCursor] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const dq = useDebounced(q);
  const dcity = useDebounced(city);
  const dskills = useDebounced(skills);
  const dstage = useDebounced(stage);

  useEffect(() => {
    navigate({ to: "/search", search: { q: dq }, replace: true });
  }, [dq, navigate]);

  const pools = useQuery({
    queryKey: ["pools"],
    queryFn: () => app<Pool[]>("/pools"),
    enabled: internal,
  });
  const key = [dq, mode, dcity, dskills, notice, expMin, expMax, source, dstage, pool, consent];
  const res = useQuery({
    queryKey: ["search", ...key],
    queryFn: () =>
      app<SearchResponse>(
        `/search/candidates${qs({
          q: dq,
          mode,
          limit: 30,
          city: dcity,
          skills: dskills.replace(/\s*,\s*/g, ",").replace(/,$/, ""),
          notice_max_days: notice,
          exp_min_months: expMin ? Number(expMin) * 12 : "",
          exp_max_months: expMax ? Number(expMax) * 12 : "",
          source,
          stage: dstage,
          pool_id: pool,
          consent: consent ? "future_jobs" : "",
        })}`,
      ),
    placeholderData: (prev) => prev,
  });
  const hits = useMemo(() => res.data?.data ?? [], [res.data]);
  useEffect(() => setCursor(0), [res.data]);

  // J and K (or the arrow keys) walk the list, Enter opens the person. Typing in a field is never hijacked.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const isField = typing(e.target);
      if (isField && !(e.target === input.current && (e.key === "ArrowDown" || e.key === "Enter")))
        return;
      if (e.key === "ArrowDown" || (!isField && e.key.toLowerCase() === "j")) {
        e.preventDefault();
        if (isField) input.current?.blur();
        setCursor((c) => Math.min(hits.length - 1, c + 1));
      } else if (e.key === "ArrowUp" || (!isField && e.key.toLowerCase() === "k")) {
        e.preventDefault();
        setCursor((c) => Math.max(0, c - 1));
      } else if (e.key === "Enter" && hits[cursor]) {
        e.preventDefault();
        navigate({ to: "/candidates/$candidateId", params: { candidateId: hits[cursor].id } });
      } else if (!isField && e.key === "f") {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hits, cursor, navigate]);
  useEffect(() => {
    document.getElementById(`hit-${cursor}`)?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  const filtered = !!(
    city ||
    skills ||
    notice ||
    expMin ||
    expMax ||
    source ||
    stage ||
    pool ||
    consent
  );
  return (
    <>
      <PageHeader
        title="Search"
        description="Find anyone you have ever met, by what they did and not only by the words in their profile."
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative min-w-60 flex-1 sm:max-w-xl">
          <SearchIcon className="pointer-events-none absolute left-3 top-3 size-4 text-muted-foreground" />
          <Input
            ref={input}
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Try: react developer who has run live events, Pune"
            className="pl-9"
            aria-label="Search everyone"
          />
        </div>
        <Select
          value={mode}
          onChange={(e) => setMode(e.target.value as typeof mode)}
          className="w-full sm:w-52"
          aria-label="How to search"
        >
          <option value="hybrid">Meaning and words</option>
          <option value="semantic">Meaning only</option>
          <option value="keyword">Words only</option>
        </Select>
        <Button
          variant="outline"
          onClick={() => setFiltersOpen((o) => !o)}
          aria-expanded={filtersOpen}
        >
          <SlidersHorizontal /> Filters{filtered ? " (on)" : ""}
        </Button>
      </div>
      {filtersOpen && (
        <div className="surface-card mb-4 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
          <Input
            value={city}
            onChange={(e) => setCity(e.target.value)}
            placeholder="City"
            aria-label="City"
          />
          <Input
            value={skills}
            onChange={(e) => setSkills(e.target.value)}
            placeholder="Skills, comma separated"
            aria-label="Skills"
          />
          <Input
            value={notice}
            onChange={(e) => setNotice(e.target.value.replace(/\D/g, ""))}
            placeholder="Notice period up to (days)"
            aria-label="Notice period up to, in days"
          />
          <div className="flex gap-2">
            <Input
              value={expMin}
              onChange={(e) => setExpMin(e.target.value.replace(/\D/g, ""))}
              placeholder="Years from"
              aria-label="Experience from, in years"
            />
            <Input
              value={expMax}
              onChange={(e) => setExpMax(e.target.value.replace(/\D/g, ""))}
              placeholder="to"
              aria-label="Experience up to, in years"
            />
          </div>
          {internal && (
            <>
              <Select
                value={source}
                onChange={(e) => setSource(e.target.value)}
                aria-label="Source"
              >
                <option value="">Any source</option>
                {DEFAULT_SOURCES.map(([k, name]) => (
                  <option key={k} value={k}>
                    {name}
                  </option>
                ))}
              </Select>
              <Input
                value={stage}
                onChange={(e) => setStage(e.target.value)}
                placeholder="Now in stage (for example Screen)"
                aria-label="Current stage"
              />
              <Select
                value={pool}
                onChange={(e) => setPool(e.target.value)}
                aria-label="Talent pool"
              >
                <option value="">Any pool</option>
                {pools.data?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
              <label className="flex items-center gap-2 text-sm font-semibold">
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(e) => setConsent(e.target.checked)}
                  className="size-4 accent-[var(--primary)]"
                />
                Only people open to future jobs
              </label>
            </>
          )}
        </div>
      )}
      <p className="mb-3 min-h-5 text-sm text-muted-foreground" aria-live="polite">
        {res.isPending
          ? "Searching..."
          : res.isError
            ? ""
            : `${hits.length} ${hits.length === 1 ? "person" : "people"}${dq ? ` for "${dq}"` : ", newest first"}${res.data ? ` · ${res.data.meta.took_ms} ms` : ""}${hits.length ? " · J and K to move, Enter to open" : ""}`}
      </p>
      {res.isPending ? (
        <div className="space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-24 w-full" />
          ))}
        </div>
      ) : res.isError ? (
        <p className="surface-card p-6 text-sm" role="alert">
          Search did not work: {(res.error as Error).message}
        </p>
      ) : hits.length === 0 ? (
        <EmptyState
          icon={Users}
          title="Nobody found"
          feature="search"
          description="Try fewer words, a different spelling, or clear the filters. Search only shows people you are allowed to see."
        />
      ) : (
        <ul className={cn("space-y-3", res.isFetching && "opacity-70")}>
          {hits.map((h, i) => (
            <ResultRow
              key={h.id}
              id={`hit-${i}`}
              hit={h}
              active={i === cursor}
              onFocus={() => setCursor(i)}
            />
          ))}
        </ul>
      )}
    </>
  );
}

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { Plus, Search, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { AddCandidateDialog } from "@/components/ats/AddCandidateDialog";
import { Avatar, Select, months } from "@/components/ats/ui";
import { EmptyState } from "@/components/shell/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { app, appPage, qs } from "@/lib/app-api";
import type { CandidateRow, Pool, TagRow } from "@/lib/ats-types";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";

export const Route = createFileRoute("/_app/candidates/")({ component: CandidatesPage });

function useDebounced<T>(v: T, ms = 250) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

function CandidatesPage() {
  const { data: session } = useSession();
  const roles = session?.user.roles ?? [];
  const canAdd = can(roles, "candidates.write");
  const internal = roles.some((r) => r !== "interviewer" && r !== "agency");
  const [q, setQ] = useState("");
  const [tag, setTag] = useState("");
  const [pool, setPool] = useState("");
  const [city, setCity] = useState("");
  const [skill, setSkill] = useState("");
  const [adding, setAdding] = useState(false);
  const dq = useDebounced(q);
  const dcity = useDebounced(city);
  const dskill = useDebounced(skill);
  const tags = useQuery({
    queryKey: ["tags"],
    queryFn: () => app<TagRow[]>("/tags"),
    enabled: internal,
  });
  const pools = useQuery({
    queryKey: ["pools"],
    queryFn: () => app<Pool[]>("/pools"),
    enabled: internal,
  });
  const list = useInfiniteQuery({
    queryKey: ["candidates", dq, tag, pool, dcity, dskill],
    initialPageParam: "",
    queryFn: ({ pageParam }) =>
      appPage<CandidateRow>(
        `/candidates${qs({ q: dq, tag, pool_id: pool, city: dcity, skill: dskill, limit: 30, cursor: pageParam })}`,
      ),
    getNextPageParam: (l) => l.next_cursor ?? undefined,
  });
  const rows = list.data?.pages.flatMap((p) => p.data) ?? [];
  const filtered = !!(dq || tag || pool || dcity || dskill);

  return (
    <>
      <PageHeader
        title="Candidates"
        description="Everyone who ever applied, in one searchable place."
        actions={
          canAdd && (
            <Button onClick={() => setAdding(true)}>
              <Plus /> Add candidate
            </Button>
          )
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative min-w-56 flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-3 size-4 text-muted-foreground" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search by name, skill, company or city"
            className="pl-9"
            aria-label="Search candidates"
          />
        </div>
        <Input
          value={skill}
          onChange={(e) => setSkill(e.target.value)}
          placeholder="Skill"
          className="w-32"
          aria-label="Filter by skill"
        />
        <Input
          value={city}
          onChange={(e) => setCity(e.target.value)}
          placeholder="City"
          className="w-32"
          aria-label="Filter by city"
        />
        {internal && (
          <>
            <Select
              value={tag}
              onChange={(e) => setTag(e.target.value)}
              className="w-40"
              aria-label="Filter by tag"
            >
              <option value="">Any tag</option>
              {tags.data?.map((t) => (
                <option key={t.id} value={t.name}>
                  {t.name} ({t.candidates})
                </option>
              ))}
            </Select>
            <Select
              value={pool}
              onChange={(e) => setPool(e.target.value)}
              className="w-44"
              aria-label="Filter by talent pool"
            >
              <option value="">Any pool</option>
              {pools.data?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </>
        )}
        {filtered && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setQ("");
              setTag("");
              setPool("");
              setCity("");
              setSkill("");
            }}
          >
            Clear
          </Button>
        )}
      </div>

      {list.isPending ? (
        <div className="space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      ) : list.isError ? (
        <p className="surface-card p-6 text-sm" role="alert">
          We could not load candidates. {(list.error as Error).message}
        </p>
      ) : rows.length === 0 ? (
        <EmptyState
          icon={Users}
          title={filtered ? "No one matches" : "No candidates yet"}
          feature="candidates"
          description={
            filtered
              ? "Try fewer filters or a different word."
              : "Add a candidate by hand, or put someone into a job from the pipeline."
          }
          action={
            !filtered && canAdd ? (
              <Button onClick={() => setAdding(true)}>
                <Plus /> Add candidate
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <ul className="space-y-2" data-testid="candidate-list">
            {rows.map((c) => (
              <li key={c.id}>
                <Link
                  to="/candidates/$candidateId"
                  params={{ candidateId: c.id }}
                  className="surface-card flex items-center gap-3 px-4 py-3 hover:border-ring"
                >
                  <Avatar name={c.full_name} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-bold">{c.full_name}</span>
                      {c.status !== "active" && (
                        <Badge variant="muted">{c.status.replace("_", " ")}</Badge>
                      )}
                      {c.tags.slice(0, 3).map((t) => (
                        <Badge key={t.name} variant="muted">
                          {t.name}
                        </Badge>
                      ))}
                    </div>
                    <p className="truncate text-sm text-muted-foreground">
                      {[
                        c.headline ?? c.current_title,
                        c.current_company,
                        c.city,
                        months(c.total_experience_months),
                      ]
                        .filter(Boolean)
                        .join(" · ") || "No details yet"}
                    </p>
                  </div>
                  <div className="hidden text-right text-xs text-muted-foreground sm:block">
                    <div className="text-base font-bold text-foreground">
                      {c.applications_count}
                    </div>
                    {c.applications_count === 1 ? "application" : "applications"}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
          {list.hasNextPage && (
            <div className="mt-4 text-center">
              <Button
                variant="outline"
                onClick={() => list.fetchNextPage()}
                disabled={list.isFetchingNextPage}
              >
                {list.isFetchingNextPage ? "Loading..." : "Show more"}
              </Button>
            </div>
          )}
        </>
      )}
      {canAdd && <AddCandidateDialog open={adding} onOpenChange={setAdding} />}
    </>
  );
}

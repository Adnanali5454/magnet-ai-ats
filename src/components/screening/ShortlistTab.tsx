import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { EyeOff, GitCompare, Lightbulb, RotateCcw, Sparkles } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { app } from "@/lib/app-api";
import { rerank, strengthReasons, whyNot, type ShortlistInputRow } from "@/lib/screening";
import type { RubricState, Shortlist, ShortlistRow, Suggestion } from "@/lib/screening-types";
import { cn } from "@/lib/utils";

const koVariant = (r: string) => (r === "fail" ? "pole" : r === "unknown" ? "warning" : "success");
const koWord = (r: string) =>
  r === "fail" ? "Must-have missed" : r === "unknown" ? "Must-have to verify" : "Meets must-haves";

interface Explain {
  lines: string[];
  note: string;
  name: string;
  rank: number;
  breakdown: {
    key: string;
    label: string;
    weight_share_pct: number;
    score: number | null;
    points: number;
    max_points: number;
    evidence: { quote: string; source: string }[];
    gap: string | null;
  }[];
  knockouts: { label: string; result: string; reason: string }[];
  model: string;
  prompt_version: string;
  rubric_version: number;
  scored_at: string;
}
interface Compare {
  criteria: { key: string; label: string; weight: number; best_score: number }[];
  people: {
    id: string;
    name: string;
    rank: number;
    match: number;
    knockout: string;
    summary: string;
    risks: string[];
    criteria: Record<
      string,
      { score: number | null; evidence: { quote: string; source: string }[]; gap: string | null }
    >;
  }[];
}

function ExplainDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const q = useQuery({
    queryKey: ["explain", id],
    queryFn: () => app<Explain>(`/applications/${id}/explain`),
    enabled: !!id,
  });
  return (
    <Dialog open={!!id} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogTitle className="text-lg">Why this ranking</DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground">
          {q.data?.note ?? "Built from the stored evidence."}
        </DialogDescription>
        {q.isPending ? (
          <Skeleton className="mt-4 h-40" />
        ) : q.data ? (
          <div className="mt-3 space-y-3 text-sm" data-testid="explain">
            <p className="font-semibold">{q.data.name}</p>
            <ul className="list-disc space-y-1 pl-5">
              {q.data.lines.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
            {q.data.knockouts.length > 0 && (
              <ul className="space-y-1">
                {q.data.knockouts.map((k) => (
                  <li key={k.label}>
                    <Badge variant={koVariant(k.result === "pass" ? "pass" : k.result)}>
                      {k.result}
                    </Badge>{" "}
                    {k.label}: {k.reason}
                  </li>
                ))}
              </ul>
            )}
            <ul className="space-y-2">
              {q.data.breakdown.map((b) => (
                <li key={b.key} className="rounded-lg bg-muted/60 p-2">
                  <div className="flex justify-between gap-2">
                    <span className="font-semibold">
                      {b.label}{" "}
                      <span className="text-xs font-normal text-muted-foreground">
                        ({b.weight_share_pct}% of the Match)
                      </span>
                    </span>
                    <span>
                      {b.score == null ? "unknown" : `${b.score}/5`} · {b.points} of {b.max_points}{" "}
                      points
                    </span>
                  </div>
                  {b.evidence.map((e) => (
                    <p
                      key={e.quote}
                      className="mt-1 border-l-2 border-primary/50 pl-2 text-xs text-muted-foreground"
                    >
                      “{e.quote}” <span className="font-semibold">{e.source}</span>
                    </p>
                  ))}
                  {b.gap && <p className="mt-1 text-xs text-warning-text">{b.gap}</p>}
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">
              {q.data.model === "mock" ? "Mock AI (no key set)" : q.data.model} ·{" "}
              {q.data.prompt_version} · rubric v{q.data.rubric_version}
            </p>
          </div>
        ) : (
          <p className="mt-3 text-sm" role="alert">
            {(q.error as Error)?.message}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

function CompareDialog({
  jobId,
  ids,
  onClose,
}: {
  jobId: string;
  ids: string[] | null;
  onClose: () => void;
}) {
  const q = useQuery({
    queryKey: ["compare", jobId, ids],
    queryFn: () =>
      app<Compare>(`/jobs/${jobId}/compare`, { method: "POST", body: { application_ids: ids } }),
    enabled: !!ids,
  });
  return (
    <Dialog open={!!ids} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-5xl">
        <DialogTitle className="text-lg">Compare side by side</DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground">
          Same criteria, same rubric version, evidence quoted from each resume.
        </DialogDescription>
        {q.isPending ? (
          <Skeleton className="mt-4 h-48" />
        ) : q.data ? (
          <div className="mt-3 overflow-x-auto" data-testid="compare">
            <table className="w-full min-w-[40rem] text-left text-sm">
              <thead>
                <tr>
                  <th className="p-2" />
                  {q.data.people.map((p) => (
                    <th key={p.id} className="p-2 align-top">
                      <p className="font-display text-base">{p.name}</p>
                      <p className="text-xs font-normal text-muted-foreground">
                        Rank {p.rank} · Match {Math.round(p.match)} ·{" "}
                        <Badge variant={koVariant(p.knockout)}>{koWord(p.knockout)}</Badge>
                      </p>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {q.data.criteria.map((c) => (
                  <tr key={c.key} className="border-t border-border align-top">
                    <th className="p-2 text-left font-semibold">
                      {c.label}
                      <span className="block text-xs font-normal text-muted-foreground">
                        weight {c.weight}
                      </span>
                    </th>
                    {q.data.people.map((p) => {
                      const x = p.criteria[c.key];
                      const best =
                        x?.score != null && x.score === c.best_score && c.best_score >= 0;
                      return (
                        <td key={p.id} className={cn("p-2", best && "bg-success/10")}>
                          <p className="font-semibold">
                            {x?.score == null ? "unknown" : `${x.score}/5`}
                          </p>
                          {x?.evidence.slice(0, 1).map((e) => (
                            <p key={e.quote} className="text-xs text-muted-foreground">
                              “{e.quote}” <span className="font-semibold">{e.source}</span>
                            </p>
                          ))}
                          {x?.score == null && (
                            <p className="text-xs text-warning-text">to verify</p>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
                <tr className="border-t border-border align-top">
                  <th className="p-2 text-left font-semibold">Summary</th>
                  {q.data.people.map((p) => (
                    <td key={p.id} className="whitespace-pre-line p-2 text-xs">
                      {p.summary}
                    </td>
                  ))}
                </tr>
                <tr className="border-t border-border align-top">
                  <th className="p-2 text-left font-semibold">Worth a look</th>
                  {q.data.people.map((p) => (
                    <td key={p.id} className="p-2 text-xs">
                      {p.risks.length ? p.risks.join(" ") : "Nothing noted"}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        ) : (
          <p className="mt-3 text-sm" role="alert">
            {(q.error as Error)?.message}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RowCard({
  r,
  rank,
  match,
  low,
  high,
  topN,
  reasons,
  checked,
  canCompare,
  canUnblind,
  onCheck,
  onExplain,
  onUnblind,
}: {
  r: ShortlistRow;
  rank: number;
  match: number;
  low: number;
  high: number;
  topN: number;
  reasons: string[];
  checked: boolean;
  canCompare: boolean;
  canUnblind: boolean;
  onCheck: () => void;
  onExplain: () => void;
  onUnblind: () => void;
}) {
  const inTop = rank <= topN;
  return (
    <li
      className={cn(
        "surface-card flex flex-col gap-2 p-4 sm:flex-row sm:items-start",
        !inTop && "opacity-90",
      )}
      data-testid="shortlist-row"
      data-rank={rank}
    >
      <div className="flex items-center gap-3 sm:w-64 sm:shrink-0">
        <span
          className={cn(
            "grid size-9 shrink-0 place-items-center rounded-full text-sm font-bold",
            inTop ? "bg-primary text-primary-foreground" : "bg-muted",
          )}
        >
          {rank}
        </span>
        <div className="min-w-0">
          {r.candidate_id ? (
            <Link
              to="/candidates/$candidateId"
              params={{ candidateId: r.candidate_id }}
              className="block truncate font-display font-bold hover:underline"
            >
              {r.name}
            </Link>
          ) : (
            <p
              className="flex items-center gap-1 truncate font-display font-bold"
              data-testid="blind-name"
            >
              <EyeOff className="size-4 shrink-0" /> {r.name}
            </p>
          )}
          <p className="truncate text-xs text-muted-foreground">
            {[r.current_title, r.current_company].filter(Boolean).join(" · ") || r.stage}
          </p>
        </div>
      </div>
      <div className="sm:w-40 sm:shrink-0">
        <p className="text-2xl font-bold" data-testid="row-match">
          {Math.round(match)}
          <span className="ml-1 text-xs font-normal text-muted-foreground">of 100</span>
        </p>
        {high - low > 1 && (
          <p className="text-xs text-muted-foreground">
            {Math.round(low)} to {Math.round(high)} once unknowns are checked
          </p>
        )}
        <Badge variant={koVariant(r.knockout)} className="mt-1">
          {koWord(r.knockout)}
        </Badge>
      </div>
      <div className="min-w-0 flex-1 text-sm">
        {reasons.length > 0 && (
          <p>
            <span className="font-semibold">{inTop ? "Why high: " : "Why not: "}</span>
            {reasons.join(" · ")}
          </p>
        )}
        {r.knockout_reasons.length > 0 && (
          <p className="text-xs text-muted-foreground">
            {r.knockout_reasons.map((k) => k.reason).join(" · ")}
          </p>
        )}
        {r.flagged && (
          <p className="text-xs text-warning-text">
            Manipulation attempt flagged on the resume. Open the candidate to see it.
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {canCompare && (
          <label className="flex items-center gap-1 text-xs">
            <input
              type="checkbox"
              checked={checked}
              onChange={onCheck}
              aria-label={`Compare ${r.name}`}
            />{" "}
            Compare
          </label>
        )}
        <Button size="sm" variant="outline" onClick={onExplain}>
          <Sparkles /> Explain
        </Button>
        {r.blinded && canUnblind && (
          <Button size="sm" variant="ghost" onClick={onUnblind}>
            Un-blind
          </Button>
        )}
      </div>
    </li>
  );
}

/** The shortlist: top N with reasons, why-not for borderline, live re-rank in the browser when weights change, compare, explain, un-blind. */
export function ShortlistTab({
  jobId,
  canManage,
  onGoScoring,
}: {
  jobId: string;
  canManage: boolean;
  onGoScoring: () => void;
}) {
  const qc = useQueryClient();
  const [topN, setTopN] = useState(10);
  const [weights, setWeights] = useState<Record<string, number> | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [explainId, setExplainId] = useState<string | null>(null);
  const [compareIds, setCompareIds] = useState<string[] | null>(null);
  const [unblindId, setUnblindId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [showAll, setShowAll] = useState(false);
  const lastMs = useRef(0);

  const sl = useQuery({
    queryKey: ["shortlist", jobId],
    queryFn: () => app<Shortlist>(`/jobs/${jobId}/shortlist?top_n=200`),
  });
  const sugg = useQuery({
    queryKey: ["suggestions", jobId],
    queryFn: () => app<{ suggestions: Suggestion[] }>(`/jobs/${jobId}/weight-suggestions`),
    enabled: canManage,
  });

  const criteria = useMemo(
    () =>
      (sl.data?.rubric?.criteria ?? []).map((c) => ({
        ...c,
        weight: weights?.[c.key] ?? c.weight,
      })),
    [sl.data, weights],
  );
  const ranked = useMemo(() => {
    if (!sl.data?.rubric) return [];
    const t0 = performance.now();
    const out = rerank(sl.data.rows as unknown as (ShortlistRow & ShortlistInputRow)[], criteria);
    lastMs.current = performance.now() - t0;
    return out;
  }, [sl.data, criteria]);
  const cutoff = ranked[topN - 1]?.result.match ?? null;
  const changed =
    !!weights &&
    criteria.some(
      (c) => sl.data?.rubric?.criteria.find((x) => x.key === c.key)?.weight !== c.weight,
    );

  const respond = useMutation({
    mutationFn: (v: { id: string; accept: boolean }) =>
      app(`/weight-suggestions/${v.id}`, { method: "POST", body: { accept: v.accept } }),
    onSuccess: (_d, v) => {
      toast(v.accept ? "Weight changed in a new rubric version" : "Dismissed");
      void qc.invalidateQueries();
    },
    onError: toastError,
  });
  const saveWeights = useMutation({
    mutationFn: async () => {
      const st = await app<RubricState>(`/jobs/${jobId}/rubric`);
      const a = st.active!;
      const saved = await app<{ version: number }>(`/jobs/${jobId}/rubric`, {
        method: "PUT",
        body: {
          criteria: a.criteria.map((c) => ({ ...c, weight: weights?.[c.key] ?? c.weight })),
          knockouts: a.knockouts,
          redFlags: a.red_flags,
          evidenceRules: a.evidence_rules,
          changeNote: "Weights changed on the shortlist",
        },
      });
      return app<{ rescored: { reweighed?: number } }>(
        `/jobs/${jobId}/rubric/${saved.version}/approve`,
        { method: "POST", body: {} },
      );
    },
    onSuccess: (r) => {
      toast(`New weights saved. ${r.rescored?.reweighed ?? 0} scores recalculated.`);
      setWeights(null);
      void qc.invalidateQueries();
    },
    onError: toastError,
  });
  const unblind = useMutation({
    mutationFn: () =>
      app(`/applications/${unblindId}/unblind`, { method: "POST", body: { reason } }),
    onSuccess: () => {
      toast("Identity shown. This was written to the audit log.");
      setUnblindId(null);
      setReason("");
      void qc.invalidateQueries();
    },
    onError: toastError,
  });

  if (sl.isPending) return <Skeleton className="h-72" />;
  if (sl.isError)
    return (
      <p className="surface-card p-5 text-sm" role="alert">
        {(sl.error as Error).message}
      </p>
    );
  const d = sl.data;
  if (!d.rubric)
    return (
      <p className="surface-card p-5 text-sm">
        There is no approved rubric yet. Write one on the Rubric tab, approve it, then score your
        applicants.
      </p>
    );
  const visible = showAll ? ranked.slice(0, 300) : ranked.slice(0, Math.max(topN + 8, 12));
  const toggle = (id: string) =>
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= 4 ? p : [...p, id]));

  return (
    <div className="space-y-5">
      {(d.unscored > 0 || d.stale > 0) && (
        <p
          className="flex flex-wrap items-center gap-2 rounded-xl bg-warning/15 px-4 py-3 text-sm"
          role="note"
        >
          {d.unscored > 0 && `${d.unscored} applicants have no score yet. `}
          {d.stale > 0 && `${d.stale} scores are from an older rubric. `}
          {canManage && (
            <Button size="sm" variant="outline" onClick={onGoScoring}>
              Go to scoring
            </Button>
          )}
        </p>
      )}
      {(sugg.data?.suggestions ?? []).map((s) => (
        <div
          key={s.id}
          className="flex flex-col gap-2 rounded-xl bg-accent/60 px-4 py-3 text-sm sm:flex-row sm:items-center"
          data-testid="suggestion"
        >
          <Lightbulb className="size-4 shrink-0 text-primary-text" />
          <p className="flex-1">
            {s.message}{" "}
            <span className="text-xs text-muted-foreground">
              A suggestion only. Nothing changes unless you accept.
            </span>
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              onClick={() => respond.mutate({ id: s.id, accept: true })}
              disabled={respond.isPending}
            >
              Accept
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => respond.mutate({ id: s.id, accept: false })}
              disabled={respond.isPending}
            >
              Not now
            </Button>
          </div>
        </div>
      ))}

      <div className="grid gap-5 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <aside className="surface-card h-fit space-y-3 p-4 lg:sticky lg:top-4" aria-label="Weights">
          <h2 className="text-base">Weights</h2>
          <p className="text-xs text-muted-foreground">
            Drag to see the ranking change right away. Nothing is saved until you save.
          </p>
          {criteria.map((c) => (
            <label key={c.key} className="block text-sm">
              <span className="flex justify-between gap-2">
                <span className="font-semibold">{c.label}</span>
                <span data-testid={`weight-${c.key}`}>{c.weight}</span>
              </span>
              <input
                type="range"
                min={0}
                max={10}
                step={0.5}
                value={c.weight}
                className="w-full"
                aria-label={`Weight of ${c.label}`}
                onChange={(e) =>
                  setWeights({
                    ...Object.fromEntries(criteria.map((x) => [x.key, x.weight])),
                    [c.key]: Number(e.target.value),
                  })
                }
              />
            </label>
          ))}
          <p className="text-xs text-muted-foreground" data-testid="rerank-ms">
            Re-ranked {ranked.length} in{" "}
            {lastMs.current < 1 ? "under 1" : Math.round(lastMs.current)} ms
          </p>
          {changed && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="ghost" onClick={() => setWeights(null)}>
                <RotateCcw /> Reset
              </Button>
              {canManage && (
                <Button
                  size="sm"
                  onClick={() => saveWeights.mutate()}
                  disabled={saveWeights.isPending}
                >
                  Save as new version
                </Button>
              )}
            </div>
          )}
          <label className="block text-sm">
            <span className="font-semibold">Shortlist size</span>
            <Input
              type="number"
              min={1}
              max={200}
              value={String(topN)}
              onChange={(e) => setTopN(Math.max(1, Math.min(200, Number(e.target.value) || 1)))}
            />
          </label>
          <p className="text-xs text-muted-foreground">
            Rubric v{d.rubric.version}. Match is the weighted sum of criterion scores. Unknown
            criteria count as 2 of 5 and are listed to verify.
          </p>
        </aside>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              {d.scored} scored of {d.scored + d.unscored}. Top {topN} shown first. Magnet ranks, a
              person decides.
            </p>
            <Button
              size="sm"
              variant="outline"
              disabled={picked.length < 2}
              onClick={() => setCompareIds(picked)}
            >
              <GitCompare /> Compare {picked.length ? `(${picked.length})` : ""}
            </Button>
          </div>
          <ol className="space-y-3" aria-label="Ranked candidates">
            {visible.map((r) => (
              <RowCard
                key={r.id}
                r={r}
                rank={r.rank}
                match={r.result.match}
                low={r.result.low}
                high={r.result.high}
                topN={topN}
                reasons={
                  r.rank <= topN
                    ? strengthReasons(r, criteria)
                    : r.rank <= topN + 8
                      ? whyNot(r, criteria, cutoff)
                      : []
                }
                checked={picked.includes(r.id)}
                canCompare
                canUnblind={canManage}
                onCheck={() => toggle(r.id)}
                onExplain={() => setExplainId(r.id)}
                onUnblind={() => setUnblindId(r.id)}
              />
            ))}
          </ol>
          {ranked.length > visible.length && (
            <Button variant="ghost" onClick={() => setShowAll(true)}>
              Show more ({ranked.length - visible.length} left)
            </Button>
          )}
          {!ranked.length && (
            <p className="surface-card p-5 text-sm">
              No scored applicants yet. Score them on the Scoring tab.
            </p>
          )}
        </div>
      </div>

      <ExplainDialog id={explainId} onClose={() => setExplainId(null)} />
      <CompareDialog jobId={jobId} ids={compareIds} onClose={() => setCompareIds(null)} />
      <Dialog open={!!unblindId} onOpenChange={(o) => !o && setUnblindId(null)}>
        <DialogContent>
          <DialogTitle className="text-lg">Show who this is</DialogTitle>
          <DialogDescription className="mt-1 text-sm text-muted-foreground">
            Blind mode keeps the first review fair. Say why you need the name now. It is written to
            the audit log.
          </DialogDescription>
          <form
            className="mt-3 space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              unblind.mutate();
            }}
          >
            <Input
              aria-label="Reason"
              required
              minLength={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="For example: shortlisted, scheduling a call"
            />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setUnblindId(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={unblind.isPending}>
                Show identity
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

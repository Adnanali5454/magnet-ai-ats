import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { app } from "@/lib/app-api";
import { RECOMMENDATIONS, RECOMMENDATION_LABELS, type Recommendation } from "@/lib/interviews";
import type { MyScorecard, ScorecardList } from "@/lib/interviews-types";

type Rating = { key: string; score?: number; evidence?: string };
export interface DraftHint {
  id: string;
  ratings: { key: string; score: number; evidence: { quote: string; start_ms: number }[] }[];
  summary: string | null;
}

/**
 * Your scorecard: a 1 to 5 rating and an evidence note per criterion, a recommendation and a summary. Save a draft any time, submit when ready
 * (submitting locks it). Other people's scorecards stay hidden until you have submitted yours. `hint` is the AI draft: it can fill the form
 * only when you press the button, you can change every field, and nothing is submitted for you.
 */
export function ScorecardForm({
  interviewId,
  hint,
  onSubmitted,
}: {
  interviewId: string;
  hint?: DraftHint | null;
  onSubmitted?: () => void;
}) {
  const qc = useQueryClient();
  const mine = useQuery({
    queryKey: ["my-scorecard", interviewId],
    queryFn: () => app<MyScorecard>(`/interviews/${interviewId}/scorecard`),
  });
  const others = useQuery({
    queryKey: ["scorecards", interviewId],
    queryFn: () => app<ScorecardList>(`/interviews/${interviewId}/scorecards`),
  });
  const [ratings, setRatings] = useState<Record<string, Rating>>({});
  const [rec, setRec] = useState<Recommendation | "">("");
  const [summary, setSummary] = useState("");
  const [amendReason, setAmendReason] = useState("");
  const [amending, setAmending] = useState(false);
  const locked = !!mine.data?.locked && !amending;

  useEffect(() => {
    const c = mine.data?.scorecard;
    if (!c) return;
    setRatings(
      Object.fromEntries(
        (c.ratings ?? []).map((r) => [r.key, { key: r.key, score: r.score, evidence: r.evidence }]),
      ),
    );
    setRec((c.recommendation as Recommendation) ?? "");
    setSummary(c.summary ?? "");
  }, [mine.data]);

  const payload = (submit: boolean) => ({
    ratings: Object.values(ratings)
      .filter((r) => r.score)
      .map((r) => ({ key: r.key, score: r.score, evidence: r.evidence || undefined })),
    recommendation: rec || undefined,
    summary: summary || undefined,
    submit,
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["my-scorecard", interviewId] });
    qc.invalidateQueries({ queryKey: ["scorecards", interviewId] });
    qc.invalidateQueries({ queryKey: ["interviews"] });
  };
  const save = useMutation({
    mutationFn: (submit: boolean) =>
      app(`/interviews/${interviewId}/scorecard`, { method: "PUT", body: payload(submit) }),
    onSuccess: (_r, submit) => {
      toast(submit ? "Scorecard submitted. Thank you." : "Draft saved");
      refresh();
      if (submit) onSubmitted?.();
    },
    onError: toastError,
  });
  const amend = useMutation({
    mutationFn: () =>
      app(`/scorecards/${mine.data!.scorecard!.id}/amend`, {
        method: "POST",
        body: { ...payload(false), submit: undefined, reason: amendReason },
      }),
    onSuccess: () => {
      toast("Amended. The old version is kept in the audit log.");
      setAmending(false);
      setAmendReason("");
      refresh();
    },
    onError: toastError,
  });

  if (mine.isError)
    return <p className="text-sm text-muted-foreground">{(mine.error as Error).message}</p>;
  if (!mine.data) return <p className="text-sm text-muted-foreground">Loading your scorecard...</p>;
  const criteria = mine.data.criteria;
  const complete = criteria.every((c) => ratings[c.key]?.score) && !!rec;

  function useHint() {
    if (!hint) return;
    // remember that the interviewer used it (best effort; the draft stays a draft)
    void app(`/scorecard-drafts/${hint.id}/status`, {
      method: "POST",
      body: { status: "used" },
    }).catch(() => undefined);
    const next: Record<string, Rating> = { ...ratings };
    for (const r of hint.ratings)
      next[r.key] = {
        key: r.key,
        score: r.score,
        evidence: r.evidence.map((e) => `"${e.quote}"`).join(" "),
      };
    setRatings(next);
    if (!summary && hint.summary) setSummary(hint.summary);
    toast("AI draft copied into your form. Please check every line.");
  }

  return (
    <div className="space-y-5" data-testid="scorecard-form">
      {locked && (
        <p className="rounded-lg bg-success/15 p-3 text-sm text-success-text">
          You submitted this scorecard. It is locked.
        </p>
      )}
      {hint && !locked && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed p-3 text-sm">
          <span>An AI draft is available. It is a starting point, not a score.</span>
          <Button size="sm" variant="outline" onClick={useHint} data-testid="use-ai-draft">
            Copy the AI draft into my form
          </Button>
        </div>
      )}
      <ul className="space-y-4">
        {criteria.map((c) => (
          <li key={c.key} className="rounded-xl border bg-card p-4">
            <p className="font-semibold">{c.label}</p>
            {c.description && <p className="text-xs text-muted-foreground">{c.description}</p>}
            <div
              role="radiogroup"
              aria-label={`Rating for ${c.label}`}
              className="mt-2 flex gap-1.5"
            >
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  role="radio"
                  aria-checked={ratings[c.key]?.score === n}
                  disabled={locked}
                  data-testid={`rate-${c.key}-${n}`}
                  onClick={() =>
                    setRatings({ ...ratings, [c.key]: { ...ratings[c.key], key: c.key, score: n } })
                  }
                  className={`size-10 rounded-lg border text-sm font-bold ${ratings[c.key]?.score === n ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-accent"} disabled:opacity-60`}
                >
                  {n}
                </button>
              ))}
              <span className="ml-2 self-center text-xs text-muted-foreground">
                1 weak, 5 excellent
              </span>
            </div>
            <textarea
              aria-label={`Evidence for ${c.label}`}
              disabled={locked}
              value={ratings[c.key]?.evidence ?? ""}
              onChange={(e) =>
                setRatings({
                  ...ratings,
                  [c.key]: { ...ratings[c.key], key: c.key, evidence: e.target.value },
                })
              }
              placeholder="What did they say or do that shows this?"
              className="mt-2 min-h-16 w-full rounded-lg border border-input bg-card p-2 text-sm"
            />
          </li>
        ))}
      </ul>
      <fieldset className="rounded-xl border bg-card p-4" disabled={locked}>
        <legend className="px-1 text-sm font-semibold">Your recommendation</legend>
        <div className="flex flex-wrap gap-2">
          {RECOMMENDATIONS.map((r) => (
            <label
              key={r}
              className={`cursor-pointer rounded-lg border px-3 py-1.5 text-sm font-semibold ${rec === r ? "border-primary bg-accent text-primary-text" : ""}`}
            >
              <input
                type="radio"
                name="rec"
                className="sr-only"
                checked={rec === r}
                onChange={() => setRec(r)}
                data-testid={`rec-${r}`}
              />
              {RECOMMENDATION_LABELS[r]}
            </label>
          ))}
        </div>
        <textarea
          aria-label="Summary"
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          placeholder="Your summary for the team (optional)"
          className="mt-3 min-h-20 w-full rounded-lg border border-input bg-card p-2 text-sm"
        />
      </fieldset>
      {!locked && !amending && (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={save.isPending}
            onClick={() => save.mutate(false)}
            data-testid="save-draft"
          >
            Save draft
          </Button>
          <Button
            disabled={!complete || save.isPending}
            onClick={() => save.mutate(true)}
            data-testid="submit-scorecard"
          >
            Submit scorecard
          </Button>
          {!complete && (
            <span className="self-center text-xs text-muted-foreground">
              Rate every criterion and choose a recommendation to submit.
            </span>
          )}
        </div>
      )}
      {mine.data.locked && !amending && (
        <Button variant="outline" onClick={() => setAmending(true)}>
          Amend with a reason
        </Button>
      )}
      {amending && (
        <div className="space-y-2 rounded-lg border p-3">
          <Input
            value={amendReason}
            onChange={(e) => setAmendReason(e.target.value)}
            placeholder="Why are you changing it? (5 characters or more)"
          />
          <div className="flex gap-2">
            <Button
              disabled={amendReason.trim().length < 5 || amend.isPending}
              onClick={() => amend.mutate()}
            >
              Save the amendment
            </Button>
            <Button variant="ghost" onClick={() => setAmending(false)}>
              Back
            </Button>
          </div>
        </div>
      )}

      <section aria-labelledby="others-h" data-testid="other-scorecards">
        <h3 id="others-h" className="mb-2 font-display text-base font-semibold">
          Other scorecards
        </h3>
        {others.data?.blind ? (
          <p className="rounded-lg bg-secondary p-3 text-sm">
            {others.data.message} Writing yours first keeps everyone's view fair.
          </p>
        ) : (
            others.data?.scorecards.filter((s) => s.user_id !== mine.data?.scorecard?.user_id) ?? []
          ).length === 0 ? (
          <p className="text-sm text-muted-foreground">No other scorecards yet.</p>
        ) : (
          <ul className="space-y-2">
            {others
              .data!.scorecards.filter((s) => s.user_id !== mine.data?.scorecard?.user_id)
              .map((s) => (
                <li key={s.id} className="rounded-xl border bg-card p-3 text-sm">
                  <p className="font-semibold">
                    {s.name} ·{" "}
                    {s.recommendation
                      ? RECOMMENDATION_LABELS[s.recommendation as Recommendation]
                      : "no recommendation"}
                  </p>
                  {s.summary && <p className="mt-1">{s.summary}</p>}
                </li>
              ))}
          </ul>
        )}
      </section>
    </div>
  );
}

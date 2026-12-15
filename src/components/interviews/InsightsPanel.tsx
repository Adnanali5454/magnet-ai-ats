import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { toast, toastError } from "@/components/ats/toast";
import { Button } from "@/components/ui/button";
import { app } from "@/lib/app-api";
import type { Coverage, Evidence, InsightsView, Moment, TalkTime } from "@/lib/transcripts-types";
import { fmtClock } from "./bits";

type Insights = {
  summary?: { text: string };
  key_moments?: Moment[];
  evidence?: Evidence[];
  talk_time?: TalkTime;
  coverage?: Coverage;
  candidate_questions?: { start_ms: number; text: string }[];
  red_flags?: { start_ms: number; label: string; quote: string }[];
  follow_ups?: string[];
};

const When = ({ id, ms }: { id: string; ms: number }) => (
  <Link
    to="/interviews/$interviewId"
    params={{ interviewId: id }}
    search={{ tab: "transcript", at: ms }}
    className="font-mono text-xs text-primary-text underline"
  >
    {fmtClock(ms)}
  </Link>
);

/** The AI notes of one interview: every claim has a quote and a time you can open. The AI draft scorecard is shown as a draft and never as a score. */
export function InsightsPanel({
  interviewId,
  canManage,
}: {
  interviewId: string;
  canManage: boolean;
}) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["insights", interviewId],
    queryFn: () => app<InsightsView>(`/interviews/${interviewId}/insights`),
  });
  const gen = useMutation({
    mutationFn: () =>
      app(`/interviews/${interviewId}/insights/generate`, { method: "POST", body: {} }),
    onSuccess: () => {
      toast("AI notes written");
      qc.invalidateQueries({ queryKey: ["insights", interviewId] });
    },
    onError: toastError,
  });
  const d = q.data;
  if (q.isError)
    return <p className="text-sm text-muted-foreground">{(q.error as Error).message}</p>;
  if (!d) return <p className="text-sm text-muted-foreground">Loading...</p>;
  if (!d.ready)
    return (
      <section className="surface-card space-y-2 p-4" data-testid="insights-empty">
        <h2 className="font-display text-base font-semibold">No AI notes yet</h2>
        <p className="text-sm text-muted-foreground">
          They are written a few minutes after the transcript arrives. You can also ask for them
          now.
        </p>
        {canManage && (
          <Button size="sm" disabled={gen.isPending} onClick={() => gen.mutate()}>
            Write the AI notes
          </Button>
        )}
      </section>
    );
  const i = d.insights as Insights;
  const tt = i.talk_time;
  const share = tt?.candidate_share == null ? null : Math.round(tt.candidate_share * 100);
  return (
    <div className="space-y-4" data-testid="insights-panel">
      <p className="rounded-lg bg-secondary p-3 text-xs">
        {d.note} Made by {d.mock ? "Mock AI (no key set)" : d.model}, prompt {d.prompt_version},{" "}
        {new Date(d.generated_at).toLocaleString("en-IN")}. Check the quotes before you rely on
        anything here.
      </p>
      <section className="surface-card space-y-2 p-4">
        <h2 className="font-display text-base font-semibold">Summary</h2>
        <p className="whitespace-pre-line text-sm">{i.summary?.text}</p>
        {canManage && (
          <Button size="sm" variant="ghost" disabled={gen.isPending} onClick={() => gen.mutate()}>
            Write them again
          </Button>
        )}
      </section>
      {tt && (
        <section className="surface-card space-y-2 p-4" data-testid="talk-time">
          <h2 className="font-display text-base font-semibold">Who talked</h2>
          {share === null || tt.interviewer_ms === 0 ? (
            <p className="text-sm text-muted-foreground">
              Speakers are not labelled yet. Say who is who in the Transcript tab.
            </p>
          ) : (
            <>
              <div
                className="flex h-3 overflow-hidden rounded-full bg-muted"
                role="img"
                aria-label={`Candidate ${share} percent, interviewer ${100 - share} percent`}
              >
                <div className="bg-primary" style={{ width: `${share}%` }} />
              </div>
              <p className="text-sm">
                Candidate {share}% · Interviewer {100 - share}% · ratio {tt.ratio}
              </p>
            </>
          )}
        </section>
      )}
      <section className="surface-card space-y-3 p-4">
        <h2 className="font-display text-base font-semibold">
          Evidence for each scorecard criterion
        </h2>
        {(i.evidence ?? []).map((c) => (
          <div key={c.key} className="text-sm">
            <p className="font-semibold">
              {c.label}{" "}
              {c.score !== null ? (
                <span className="font-normal text-muted-foreground">
                  AI suggests {c.score} of 5, confidence {Math.round(c.confidence * 100)}%
                </span>
              ) : (
                <span className="font-normal text-muted-foreground">
                  no evidence found, not a low score
                </span>
              )}
            </p>
            {c.evidence.map((e) => (
              <p key={e.start_ms + e.quote} className="mt-1 border-l-2 pl-2 text-muted-foreground">
                "{e.quote}" <When id={interviewId} ms={e.start_ms} />
              </p>
            ))}
          </div>
        ))}
      </section>
      <div className="grid gap-4 md:grid-cols-2">
        <section className="surface-card space-y-2 p-4">
          <h2 className="font-display text-base font-semibold">Key moments</h2>
          {(i.key_moments ?? []).length === 0 && (
            <p className="text-sm text-muted-foreground">None found.</p>
          )}
          {(i.key_moments ?? []).map((m) => (
            <p key={m.seg} className="text-sm">
              <When id={interviewId} ms={m.start_ms} /> <strong>{m.label}</strong>: "{m.quote}"
            </p>
          ))}
        </section>
        <section className="surface-card space-y-2 p-4" data-testid="coverage">
          <h2 className="font-display text-base font-semibold">
            Question guide covered: {i.coverage?.percent ?? 0}%
          </h2>
          {(i.coverage?.rows ?? []).map((r) => (
            <p key={r.key} className="text-sm">
              {r.covered ? "Asked" : "Not asked"}: {r.criterion}
            </p>
          ))}
        </section>
        <section className="surface-card space-y-2 p-4">
          <h2 className="font-display text-base font-semibold">What the candidate asked</h2>
          {(i.candidate_questions ?? []).length === 0 && (
            <p className="text-sm text-muted-foreground">No questions.</p>
          )}
          {(i.candidate_questions ?? []).map((m) => (
            <p key={m.start_ms} className="text-sm">
              <When id={interviewId} ms={m.start_ms} /> "{m.text}"
            </p>
          ))}
        </section>
        <section className="surface-card space-y-2 p-4">
          <h2 className="font-display text-base font-semibold">Worth a follow up</h2>
          {(i.red_flags ?? []).map((m) => (
            <p key={m.start_ms} className="text-sm">
              <When id={interviewId} ms={m.start_ms} /> {m.label}: "{m.quote}"
            </p>
          ))}
          {(i.follow_ups ?? []).map((f) => (
            <p key={f} className="text-sm">
              {f}
            </p>
          ))}
          {!(i.red_flags ?? []).length && !(i.follow_ups ?? []).length && (
            <p className="text-sm text-muted-foreground">Nothing.</p>
          )}
        </section>
      </div>
    </div>
  );
}

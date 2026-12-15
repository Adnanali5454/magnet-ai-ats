/* eslint-disable @typescript-eslint/no-explicit-any */
/** One attempt for a person to read and grade. AI shows suggestions with the quotes that back them; only a person's score is final. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Sparkles } from "lucide-react";
import { useState } from "react";
import { when } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { app } from "@/lib/app-api";
import { TYPE_LABELS, type QuestionType } from "@/lib/assessments";

const SIGNAL_LABEL: Record<string, string> = {
  blur: "Window lost focus",
  hidden: "Tab hidden",
  paste: "Pasted text",
  copy: "Copied text",
  cut: "Cut text",
  fullscreen_exit: "Left full screen",
  offline: "Went offline",
  context_menu: "Right click",
};

export function AttemptReview({ id, canGrade }: { id: string; canGrade: boolean }) {
  const qc = useQueryClient();
  const r = useQuery({
    queryKey: ["assessments", "attempt", id],
    queryFn: () => app<any>(`/assessment-attempts/${id}`),
  });
  const regrade = useMutation({
    mutationFn: () => app(`/assessment-attempts/${id}/regrade`, { method: "POST", body: {} }),
    onSuccess: () => (
      toast("Grading started again"),
      qc.invalidateQueries({ queryKey: ["assessments"] })
    ),
    onError: toastError,
  });
  if (r.isPending) return <Skeleton className="h-60" />;
  if (r.isError) return <p role="alert">{(r.error as Error).message}</p>;
  const d = r.data;
  const res = d.result;
  return (
    <div className="space-y-6">
      <section className="surface-card flex flex-wrap items-center gap-4 p-5" aria-label="Result">
        <div>
          <p className="text-xs text-muted-foreground">
            {d.assessment.name} · started {when(d.attempt.started_at)}
            {d.attempt.submit_reason && d.attempt.submit_reason !== "candidate"
              ? ` · submitted by ${d.attempt.submit_reason.replace("_", " ")}`
              : ""}
          </p>
          <h2 className="text-xl">
            {d.candidate.name} {d.candidate.blinded && <Badge variant="muted">blind mode</Badge>}
          </h2>
        </div>
        {res ? (
          <div className="ml-auto text-right">
            <p className="text-3xl font-bold">{Math.round(res.percent)}%</p>
            <p className="text-sm text-muted-foreground">
              {res.score} of {res.max_score} points
              {res.passed != null && d.assessment.pass_percent != null
                ? ` · pass mark ${d.assessment.pass_percent}% ${res.passed ? "met" : "not met"}`
                : ""}
            </p>
            {res.needs_review > 0 && (
              <Badge variant="warning">
                {res.needs_review} answer{res.needs_review === 1 ? "" : "s"} waiting for your score
              </Badge>
            )}
          </div>
        ) : (
          <p className="ml-auto text-sm text-muted-foreground">Not graded yet.</p>
        )}
        {canGrade && d.attempt.status !== "in_progress" && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => regrade.mutate()}
            disabled={regrade.isPending}
          >
            Grade again
          </Button>
        )}
      </section>

      <Integrity d={d} />

      {d.sections.map((s: any) => (
        <section key={s.section_id} className="space-y-3" aria-label={s.title}>
          <h2 className="text-base">{s.title}</h2>
          {s.answers.map((a: any) => (
            <Answer
              key={a.answer_id}
              a={a}
              canGrade={canGrade && d.attempt.status !== "in_progress"}
              onSaved={() => qc.invalidateQueries({ queryKey: ["assessments"] })}
            />
          ))}
        </section>
      ))}
    </div>
  );
}

function Integrity({ d }: { d: any }) {
  const i = d.integrity;
  const flags: any[] = d.result?.flags ?? [];
  if (!i.monitored && !flags.length) return null;
  return (
    <section className="surface-card space-y-3 p-5" aria-label="Integrity signals">
      <h2 className="flex items-center gap-2 text-base">
        <AlertTriangle className="size-4 text-warning-text" aria-hidden="true" /> Integrity signals
      </h2>
      <p className="text-sm text-muted-foreground">{i.note}</p>
      {flags.length === 0 ? (
        <p className="text-sm">Nothing unusual was recorded.</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {flags.map((f) => (
            <li key={f.key}>
              <Badge variant={f.severity === "warn" ? "warning" : "muted"}>
                {f.severity === "warn" ? "look at this" : "for info"}
              </Badge>{" "}
              <strong>{f.label}</strong>
              <span className="text-muted-foreground"> {f.detail}</span>
            </li>
          ))}
        </ul>
      )}
      {Object.keys(i.event_counts).length > 0 && (
        <p className="text-xs text-muted-foreground">
          {Object.entries(i.event_counts)
            .map(([k, n]) => `${SIGNAL_LABEL[k] ?? k}: ${n}`)
            .join(" · ")}
        </p>
      )}
      {i.snapshots?.length > 0 && (
        <div>
          <p className="mb-1 text-sm font-semibold">
            Camera pictures ({i.snapshots.length}). Opening one is logged.
          </p>
          <ul className="flex flex-wrap gap-2">
            {i.snapshots
              .filter((s: any) => s.has_image)
              .slice(0, 12)
              .map((s: any) => (
                <li key={s.id}>
                  <a
                    className="text-sm underline"
                    href={`/api/assessments/snapshot/${s.id}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {when(s.taken_at)}
                    {s.face_present === false ? " (no face seen)" : ""}
                  </a>
                </li>
              ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function Answer({ a, canGrade, onSaved }: { a: any; canGrade: boolean; onSaved(): void }) {
  const suggested = a.ai?.criteria ? a.auto_score : null;
  const [score, setScore] = useState<string>(String(a.human_score ?? a.score ?? ""));
  const [note, setNote] = useState<string>(a.human_note ?? "");
  const save = useMutation({
    mutationFn: () =>
      app(`/assessment-answers/${a.answer_id}/grade`, {
        method: "PUT",
        body: { score: Number(score), note: note || undefined },
      }),
    onSuccess: () => (toast("Score saved"), onSaved()),
    onError: toastError,
  });
  const confirmed = a.human_score != null;
  return (
    <article className="surface-card space-y-3 p-4">
      <header className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-40 flex-1 text-sm font-semibold">{a.title}</h3>
        <Badge variant="muted">{TYPE_LABELS[a.type as QuestionType] ?? a.type}</Badge>
        <span className="text-sm">
          {a.score ?? "-"} / {a.max_points}
        </span>
        {confirmed ? (
          <Badge variant="success">scored by a person</Badge>
        ) : a.graded_by === "auto" || a.graded_by === "code" ? (
          <Badge variant="muted">automatic</Badge>
        ) : a.answered ? (
          <Badge variant="warning">needs your score</Badge>
        ) : (
          <Badge variant="muted">not answered</Badge>
        )}
      </header>
      {a.prompt && <p className="whitespace-pre-wrap text-sm text-muted-foreground">{a.prompt}</p>}
      <Response a={a} />
      {a.ai?.criteria && (
        <div className="rounded-lg bg-accent/50 p-3 text-sm">
          <p className="flex items-center gap-1 font-semibold">
            <Sparkles className="size-4 text-primary-text" aria-hidden="true" /> AI suggestion (not
            final)
            <span className="font-normal text-muted-foreground">
              {a.ai.model_version ? ` · ${a.ai.model_version}` : ""}
              {a.ai.at ? ` · ${when(a.ai.at)}` : ""}
              {a.ai.mock ? " · sample AI" : ""}
            </span>
          </p>
          {a.ai.summary && <p className="mt-1">{a.ai.summary}</p>}
          <ul className="mt-2 space-y-2">
            {a.ai.criteria.map((c: any) => (
              <li key={c.key}>
                <span className="font-semibold">{c.label}</span> {c.points} / {c.max}
                {c.evidence?.map((q: string, i: number) => (
                  <blockquote
                    key={i}
                    className="ml-2 mt-1 border-l-2 border-primary pl-2 text-muted-foreground"
                  >
                    "{q}"
                  </blockquote>
                ))}
                {c.note && <span className="block text-xs text-muted-foreground">{c.note}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {a.ai?.error && <p className="text-sm text-warning-text">{a.ai.error}</p>}
      {canGrade && a.answered && (
        <div className="flex flex-wrap items-end gap-2 border-t border-border pt-3">
          <label className="text-sm">
            <span className="mb-1 block font-semibold">Your score (0 to {a.max_points})</span>
            <Input
              className="w-28"
              type="number"
              min={0}
              max={a.max_points}
              step={0.5}
              value={score}
              onChange={(e) => setScore(e.target.value)}
            />
          </label>
          <label className="min-w-48 flex-1 text-sm">
            <span className="mb-1 block font-semibold">Note (optional)</span>
            <Input value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
          </label>
          {suggested != null && !confirmed && (
            <Button variant="outline" size="sm" onClick={() => setScore(String(suggested))}>
              Use AI score ({suggested})
            </Button>
          )}
          <Button size="sm" disabled={save.isPending || score === ""} onClick={() => save.mutate()}>
            {confirmed ? "Change score" : "Confirm score"}
          </Button>
        </div>
      )}
    </article>
  );
}

function Response({ a }: { a: any }) {
  const box =
    "max-h-80 overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-muted/50 p-3 text-sm";
  if (!a.answered) return <p className="text-sm text-muted-foreground">No answer.</p>;
  if (a.options)
    return (
      <ul className="space-y-1 text-sm">
        {a.options.map((o: any) => (
          <li key={o.id} className={o.picked ? "font-semibold" : ""}>
            {o.picked ? "[x] " : "[ ] "}
            {o.text}
            {o.correct ? " (correct)" : ""}
            {o.share != null ? ` (${o.share}% credit)` : ""}
          </li>
        ))}
      </ul>
    );
  if (a.type === "typing")
    return (
      <div>
        <p className="text-sm">
          {a.metrics
            ? `${Math.round(a.metrics.wpm)} words per minute, ${Math.round(a.metrics.accuracy)}% accurate`
            : ""}
        </p>
        <pre className={box}>{a.typed}</pre>
      </div>
    );
  if (a.type === "coding")
    return (
      <div className="space-y-2">
        <p className="text-sm">
          {a.language} · {a.runs.length} test run{a.runs.length === 1 ? "" : "s"}
          {a.runs[0]
            ? ` · last: ${a.runs[0].passed}/${a.runs[0].total} (${a.runs[0].mode}) ${a.runs[0].status}`
            : ""}
        </p>
        <pre className={`${box} font-mono`}>{a.source}</pre>
        {a.ai?.code && (
          <p className="text-sm">
            Final check: {a.ai.code.passed} of {a.ai.code.total} tests passed.
          </p>
        )}
      </div>
    );
  if (a.type === "whiteboard")
    return a.png ? (
      <img
        src={a.png}
        alt="The candidate's drawing"
        className="max-h-96 rounded-lg border border-border bg-white"
      />
    ) : (
      <p className="text-sm text-muted-foreground">An empty drawing.</p>
    );
  if (a.type === "figma_link")
    return (
      <p className="text-sm">
        {a.url ? (
          <a className="underline" href={a.url} target="_blank" rel="noreferrer noopener">
            {a.url}
          </a>
        ) : (
          "No link."
        )}
        {a.note ? ` - ${a.note}` : ""}
      </p>
    );
  if (a.files || a.url || a.note)
    return (
      <div className="space-y-1 text-sm">
        {a.text && <pre className={box}>{a.text}</pre>}
        {a.url && (
          <p>
            Link:{" "}
            <a className="underline" href={a.url} target="_blank" rel="noreferrer noopener">
              {a.url}
            </a>
          </p>
        )}
        {(a.files ?? []).map((f: any) => (
          <p key={f.id}>
            <a className="underline" href={`/api/assessments/file/${f.id}`}>
              Download {f.name}
            </a>{" "}
            ({Math.round(f.size / 1024)} KB)
          </p>
        ))}
        {a.note && <p className="text-muted-foreground">{a.note}</p>}
      </div>
    );
  return <pre className={box}>{a.text ?? ""}</pre>;
}

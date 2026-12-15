import { CircleHelp, ShieldCheck, TriangleAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { PanelMatch } from "@/lib/screening-types";
import { when } from "../ats/ui";

const koVariant = (r: string) => (r === "pass" ? "success" : r === "fail" ? "pole" : "warning");
const koText = (r: string) =>
  r === "pass" ? "Meets" : r === "fail" ? "Does not meet" : "To verify";

/** The AI panel body on Candidate 360: Match with its range, knock-outs, per-criterion evidence with source, to verify, risks, questions, versions. */
export function MatchView({ m, jobTitle }: { m: PanelMatch; jobTitle: string }) {
  return (
    <div className="mt-1 space-y-3">
      <div>
        <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
          Match for {jobTitle}
        </p>
        <div className="mt-1 flex flex-wrap items-baseline gap-2">
          <span className="text-3xl font-bold" data-testid="match-score">
            {Math.round(m.score ?? 0)}
          </span>
          <span className="text-sm text-muted-foreground">out of 100</span>
          {m.range && m.range.high - m.range.low > 1 && (
            <span className="text-xs text-muted-foreground">
              (between {Math.round(m.range.low)} and {Math.round(m.range.high)} until the unknowns
              are checked)
            </span>
          )}
        </div>
        {m.confidence != null && (
          <p className="text-xs text-muted-foreground">
            Confidence {Math.round(m.confidence * 100)}%
            {m.coverage != null &&
              ` · evidence found for ${Math.round(m.coverage * 100)}% of the weight`}
          </p>
        )}
      </div>
      {m.summary_lines.length > 0 && (
        <ul className="space-y-1 text-sm">
          {m.summary_lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      )}
      {m.knockouts.outcomes.length > 0 && (
        <div>
          <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
            Must-haves
          </p>
          <ul className="mt-1 space-y-1">
            {m.knockouts.outcomes.map((o) => (
              <li key={o.key} className="flex items-start gap-2 text-sm">
                <Badge variant={koVariant(o.result)}>{koText(o.result)}</Badge>
                <span>
                  {o.label}
                  <span className="block text-xs text-muted-foreground">{o.reason}</span>
                </span>
              </li>
            ))}
          </ul>
          {m.knockouts.overall === "fail" && (
            <p className="mt-1 text-xs text-muted-foreground">
              A must-have is not met. Magnet only flags it. A person decides.
            </p>
          )}
        </div>
      )}
      <ul className="space-y-2">
        {m.criteria.map((cr) => (
          <li key={cr.key} className="rounded-lg bg-muted/60 p-2 text-sm">
            <div className="flex justify-between gap-2">
              <span className="font-semibold">
                {cr.label}
                {cr.weight != null && (
                  <span className="ml-1 text-xs font-normal text-muted-foreground">
                    weight {cr.weight}
                  </span>
                )}
              </span>
              <span>{cr.score == null ? "unknown" : `${cr.score}/5`}</span>
            </div>
            {cr.evidence.length ? (
              cr.evidence.map((ev) => (
                <p
                  key={ev.quote}
                  className="mt-1 border-l-2 border-primary/50 pl-2 text-xs text-muted-foreground"
                >
                  “{ev.quote}”<span className="ml-1 font-semibold">{ev.source}</span>
                </p>
              ))
            ) : (
              <p className="mt-1 flex items-center gap-1 text-xs text-warning-text">
                <CircleHelp className="size-3" /> No evidence yet. Unknown is not zero: to verify.
              </p>
            )}
            {cr.weak && (
              <p className="mt-1 text-xs text-warning-text">
                Thin evidence: short, or some of it could not be checked. Worth a look.
              </p>
            )}
            {cr.score != null && cr.confidence != null && cr.confidence < 0.5 && (
              <p className="mt-1 text-xs text-muted-foreground">
                Low confidence ({Math.round(cr.confidence * 100)}%)
              </p>
            )}
          </li>
        ))}
      </ul>
      {m.red_flags.length > 0 && (
        <div className="rounded-lg bg-warning/15 p-2 text-sm">
          <p className="flex items-center gap-1 font-semibold">
            <TriangleAlert className="size-4" /> Red flags from your rubric
          </p>
          {m.red_flags.map((f) => (
            <p key={f.key} className="text-xs">
              {f.label}: “{f.quote}” ({f.source})
            </p>
          ))}
        </div>
      )}
      {m.risks.length > 0 && (
        <div>
          <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
            Worth a look
          </p>
          <ul className="mt-1 list-disc space-y-1 pl-4 text-sm">
            {m.risks.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
      )}
      {m.questions.length > 0 && (
        <div>
          <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
            Questions to ask
          </p>
          <ul className="mt-1 list-disc space-y-1 pl-4 text-sm">
            {m.questions.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
        <ShieldCheck className="size-3" />
        {m.model === "mock" ? "Mock AI (no key set)" : m.model} · {m.prompt_version} · rubric v
        {m.rubric_version ?? "default"} · {when(m.at)}
        {m.cost_usd != null && m.cost_usd > 0 && ` · $${m.cost_usd.toFixed(4)}`}
      </p>
      {m.redaction && (
        <p className="text-xs text-muted-foreground">
          Name, contact, address, gender cues, age, marital status, religion and college were
          removed before scoring.
        </p>
      )}
    </div>
  );
}

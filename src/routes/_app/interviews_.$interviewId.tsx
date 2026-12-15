import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute, useSearch } from "@tanstack/react-router";
import { EyeOff, FileText } from "lucide-react";
import { useState } from "react";
import { InsightsPanel } from "@/components/interviews/InsightsPanel";
import { ScorecardForm } from "@/components/interviews/ScorecardForm";
import { TranscriptViewer } from "@/components/interviews/TranscriptViewer";
import { StatusBadge, Tabs, fmtTime } from "@/components/interviews/bits";
import { PageHeader } from "@/components/shell/PageHeader";
import { Skeleton } from "@/components/ui/skeleton";
import { app } from "@/lib/app-api";
import {
  RECOMMENDATION_LABELS,
  TYPE_LABELS,
  type InterviewType,
  type Recommendation,
} from "@/lib/interviews";
import type { PanelKit } from "@/lib/interviews-types";
import type { InsightsView } from "@/lib/transcripts-types";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";

export const Route = createFileRoute("/_app/interviews_/$interviewId")({
  component: InterviewPage,
});

const TABS = [
  ["kit", "Panel kit"],
  ["scorecard", "My scorecard"],
  ["transcript", "Transcript"],
  ["notes", "AI notes"],
] as const;

function InterviewPage() {
  const { interviewId } = Route.useParams();
  const search = useSearch({ strict: false }) as {
    tab?: "kit" | "scorecard" | "transcript" | "notes";
    at?: number;
  };
  const { data: session } = useSession();
  const roles = session?.user.roles ?? [];
  const canSeeTranscript = can(roles, "transcripts.view");
  const canManage = can(roles, "transcripts.manage");
  const [tab, setTab] = useState<(typeof TABS)[number][0]>(search.tab ?? "kit");
  const insights = useQuery({
    queryKey: ["insights", interviewId],
    queryFn: () => app<InsightsView>(`/interviews/${interviewId}/insights`),
    enabled: canSeeTranscript,
  });
  const draft = insights.data?.draft;
  const kit = useQuery({
    queryKey: ["kit", interviewId],
    queryFn: () => app<PanelKit>(`/interviews/${interviewId}/kit`),
  });
  const k = kit.data;
  return (
    <>
      <PageHeader
        title={k ? `${k.candidate.name}` : "Interview"}
        description={
          k
            ? `${k.job.title} · ${TYPE_LABELS[k.interview.type as InterviewType]} · round ${k.interview.round}`
            : undefined
        }
        crumbs={[
          { label: "Home", to: "/" },
          { label: "Interviews", to: "/interviews" },
          { label: k?.candidate.name ?? "Interview" },
        ]}
        actions={
          k && (
            <Link
              className="text-sm font-semibold text-primary-text underline"
              to="/interviews/debrief/$applicationId"
              params={{ applicationId: k.interview.application_id }}
            >
              Debrief
            </Link>
          )
        }
      />
      {!k ? (
        <Skeleton className="h-64" />
      ) : (
        <>
          <p className="mb-4 flex flex-wrap items-center gap-2 text-sm">
            <StatusBadge status={k.interview.status} />
            {fmtTime(k.interview.starts_at, k.interview.timezone)}
            {k.interview.meeting_url && (
              <a
                className="font-semibold text-primary-text underline"
                href={k.interview.meeting_url}
                rel="noreferrer"
                target="_blank"
              >
                Join
              </a>
            )}
            <span className="text-muted-foreground">
              Recording {k.recording.enabled ? "on (candidate agreed)" : "off"}
            </span>
          </p>
          <Tabs
            tabs={canSeeTranscript ? TABS : TABS.slice(0, 2)}
            value={tab}
            onChange={setTab}
            label="Interview sections"
          />
          {tab === "kit" && <KitView k={k} />}
          {tab === "scorecard" && (
            <ScorecardForm
              interviewId={interviewId}
              hint={
                draft && draft.status !== "dismissed"
                  ? {
                      id: draft.id,
                      ratings: draft.ratings.map((r) => ({
                        key: r.key,
                        score: r.score,
                        evidence: r.evidence,
                      })),
                      summary: draft.summary,
                    }
                  : null
              }
            />
          )}
          {tab === "transcript" && canSeeTranscript && (
            <TranscriptViewer interviewId={interviewId} canManage={canManage} at={search.at} />
          )}
          {tab === "notes" && canSeeTranscript && (
            <InsightsPanel interviewId={interviewId} canManage={canManage} />
          )}
        </>
      )}
    </>
  );
}

function KitView({ k }: { k: PanelKit }) {
  return (
    <div className="grid gap-4 lg:grid-cols-2" data-testid="panel-kit">
      <section className="surface-card space-y-2 p-4">
        <h2 className="font-display text-base font-semibold">Candidate</h2>
        {k.candidate.blinded && (
          <p className="flex items-center gap-2 rounded-lg bg-accent/60 p-2 text-xs">
            <EyeOff className="size-4" /> Blind mode is on for this job. Name, city and the original
            resume are hidden.
          </p>
        )}
        <p className="text-sm">
          {k.candidate.headline ?? k.candidate.current_title}
          {k.candidate.current_company ? ` at ${k.candidate.current_company}` : ""}
        </p>
        {k.candidate.summary && (
          <p className="text-sm text-muted-foreground">{k.candidate.summary}</p>
        )}
        <ul className="flex flex-wrap gap-1.5">
          {k.candidate.skills.slice(0, 14).map((s) => (
            <li key={s} className="rounded-full bg-accent px-2 py-0.5 text-xs text-primary-text">
              {s}
            </li>
          ))}
        </ul>
        {k.candidate.experience.map((e, i) => (
          <p key={i} className="text-sm">
            {e.title} · {e.company}{" "}
            <span className="text-xs text-muted-foreground">
              {e.start} to {e.end ?? "now"}
            </span>
          </p>
        ))}
        {k.resume && (
          <a
            className="inline-flex items-center gap-1 text-sm font-semibold text-primary-text underline"
            href={`/api/files/${k.resume.id}`}
            target="_blank"
            rel="noreferrer"
          >
            <FileText className="size-4" /> Open the resume
          </a>
        )}
      </section>
      <section className="surface-card space-y-2 p-4">
        <h2 className="font-display text-base font-semibold">What to cover</h2>
        <ul className="space-y-2 text-sm">
          {k.scorecard_criteria.map((c) => (
            <li key={c.key}>
              <strong>{c.label}</strong>
              {c.description && <span className="text-muted-foreground"> · {c.description}</span>}
            </li>
          ))}
        </ul>
        <h3 className="pt-2 text-sm font-semibold">Suggested questions</h3>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {k.suggested_questions.map((q) => (
            <li key={q.criterion}>{q.question}</li>
          ))}
        </ul>
      </section>
      <section className="surface-card space-y-2 p-4">
        <h2 className="font-display text-base font-semibold">Earlier rounds</h2>
        {k.previous_rounds.length === 0 && (
          <p className="text-sm text-muted-foreground">This is the first round.</p>
        )}
        {k.previous_rounds.map((p) => (
          <div key={p.interview_id} className="text-sm">
            <p className="font-semibold">Round {p.round}</p>
            {p.hidden ? (
              <p className="text-muted-foreground">
                Submit your own scorecard first to see these notes.
              </p>
            ) : (
              p.scorecards.map((s, i) => (
                <p key={i}>
                  {s.name}:{" "}
                  {s.recommendation
                    ? RECOMMENDATION_LABELS[s.recommendation as Recommendation]
                    : "no recommendation"}
                  . {s.summary}
                </p>
              ))
            )}
          </div>
        ))}
      </section>
      <section className="surface-card space-y-2 p-4">
        <h2 className="font-display text-base font-semibold">Team notes</h2>
        {k.notes.length === 0 && <p className="text-sm text-muted-foreground">No shared notes.</p>}
        {k.notes.map((n, i) => (
          <p key={i} className="text-sm">
            <strong>{n.author}</strong>: {n.body}
          </p>
        ))}
      </section>
    </div>
  );
}

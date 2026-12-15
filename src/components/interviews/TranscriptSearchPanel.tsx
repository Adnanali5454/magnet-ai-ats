import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { app, qs } from "@/lib/app-api";
import type { TranscriptSearch } from "@/lib/transcripts-types";
import { fmtClock } from "./bits";

/** "Candidates who talked about Figma prototyping": search across every transcript you may read. Names follow blind mode. */
export function TranscriptSearchPanel() {
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const r = useQuery({
    queryKey: ["transcript-search", q],
    queryFn: () => app<TranscriptSearch>(`/transcripts/search${qs({ q, limit: 15 })}`),
    enabled: q.length >= 2,
  });
  const words = q.split(/\s+/).filter((w) => w.length > 2);
  return (
    <div className="space-y-4" data-testid="transcript-search">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setQ(text.trim());
        }}
      >
        <Input
          aria-label="Search what candidates said"
          placeholder="For example: Figma prototyping"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <Button type="submit">Search</Button>
      </form>
      {q && r.isPending && <p className="text-sm text-muted-foreground">Searching...</p>}
      {r.data && r.data.results.length === 0 && (
        <p className="text-sm text-muted-foreground">
          Nobody said anything like that in the transcripts you can read.
        </p>
      )}
      <ul className="space-y-3">
        {(r.data?.results ?? []).map((x) => (
          <li key={x.interview_id} className="surface-card p-4 text-sm">
            <p className="flex flex-wrap items-center justify-between gap-2">
              <span>
                <strong>{x.candidate.name}</strong> · {x.job_title} · round {x.round}
              </span>
              <Link
                className="text-xs font-semibold text-primary-text underline"
                to="/interviews/$interviewId"
                params={{ interviewId: x.interview_id }}
                search={{ tab: "transcript", at: x.start_ms }}
              >
                Open at {fmtClock(x.start_ms)}
              </Link>
            </p>
            {x.snippet.map((s) => (
              <p key={s.start_ms} className="mt-1 text-muted-foreground">
                <span className="font-mono text-xs">{fmtClock(s.start_ms)}</span>{" "}
                {s.speaker_role ?? ""}:{" "}
                {s.text
                  .split(
                    new RegExp(
                      `(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") || "$^"})`,
                      "gi",
                    ),
                  )
                  .map((p, i) =>
                    i % 2 ? (
                      <mark key={i} className="rounded bg-warning/40 px-0.5 text-foreground">
                        {p}
                      </mark>
                    ) : (
                      <span key={i}>{p}</span>
                    ),
                  )}
              </p>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}

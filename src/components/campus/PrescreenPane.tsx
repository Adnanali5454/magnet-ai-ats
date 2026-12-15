/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { Field, ScoreChip, Select, when } from "@/components/ats/ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { app, qs } from "@/lib/app-api";

const TONE: Record<string, "default" | "muted" | "pole" | "success" | "warning"> = {
  invited: "muted",
  in_progress: "default",
  completed: "success",
  stopped: "pole",
  declined: "muted",
  expired: "muted",
};
const TEXT: Record<string, string> = {
  invited: "Waiting for YES",
  in_progress: "Answering",
  completed: "Done",
  stopped: "Stopped",
  declined: "Declined",
  expired: "Expired",
};

export function PrescreenPane({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState<string | null>(null);
  const [review, setReview] = useState("pending");
  const list = useQuery({
    queryKey: ["prescreens", review],
    queryFn: () => app<any>(`/prescreens${qs({ review_status: review === "all" ? "" : review })}`),
  });
  const [start, setStart] = useState({ application_id: "", channel: "whatsapp" });
  const begin = useMutation({
    mutationFn: () => app<any>("/prescreens", { method: "POST", body: start }),
    onSuccess: () => {
      toast("Invitation queued. Nothing is asked until the candidate replies YES.");
      qc.invalidateQueries({ queryKey: ["prescreens"] });
    },
    onError: toastError,
  });
  return (
    <div className="space-y-4" data-testid="prescreen-pane">
      <p className="text-sm text-muted-foreground">
        A short chat on WhatsApp or a voice call. The candidate says yes first, STOP always works,
        software scores the answers against the job's criteria, and a person reviews every result.
        Nothing moves in the pipeline from here.
      </p>
      {canManage && (
        <section className="surface-card p-4">
          <h2 className="mb-2 font-display text-base font-semibold">Start a pre-screen</h2>
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Application id" hint="Copy it from the candidate page.">
              <Input
                value={start.application_id}
                onChange={(e) => setStart({ ...start, application_id: e.target.value.trim() })}
              />
            </Field>
            <Field label="How">
              <Select
                value={start.channel}
                onChange={(e) => setStart({ ...start, channel: e.target.value })}
              >
                <option value="whatsapp">WhatsApp chat</option>
                <option value="voice">Voice call</option>
              </Select>
            </Field>
            <Button
              disabled={!start.application_id || begin.isPending}
              onClick={() => begin.mutate()}
            >
              Send the invitation
            </Button>
          </div>
        </section>
      )}
      <Field label="Review state">
        <Select value={review} onChange={(e) => setReview(e.target.value)}>
          <option value="pending">Waiting for a person</option>
          <option value="accepted">Accepted</option>
          <option value="overridden">Overridden</option>
          <option value="all">All</option>
        </Select>
      </Field>
      <ul className="space-y-2">
        {(list.data?.prescreens ?? []).length === 0 && (
          <li className="text-sm text-muted-foreground">Nothing here.</li>
        )}
        {(list.data?.prescreens ?? []).map((p: any) => (
          <li key={p.id} className="surface-card p-3" data-testid="prescreen-row">
            <button
              className="flex w-full flex-wrap items-center justify-between gap-2 text-left"
              aria-expanded={open === p.id}
              onClick={() => setOpen(open === p.id ? null : p.id)}
            >
              <span>
                <strong>{p.candidate}</strong>{" "}
                <span className="text-xs text-muted-foreground">
                  {p.channel === "voice" ? "Voice" : "WhatsApp"} · {when(p.created_at)}
                </span>
              </span>
              <span className="flex items-center gap-2 text-xs">
                <ScoreChip score={p.match} />
                {p.flags.length > 0 && <Badge variant="warning">{p.flags.length} flags</Badge>}
                <Badge variant={TONE[p.status] ?? "muted"}>{TEXT[p.status] ?? p.status}</Badge>
              </span>
            </button>
            {open === p.id && <Detail id={p.id} canManage={canManage} />}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Detail({ id, canManage }: { id: string; canManage: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["prescreen", id], queryFn: () => app<any>(`/prescreens/${id}`) });
  const [note, setNote] = useState("");
  const decide = useMutation({
    mutationFn: (decision: string) =>
      app<any>(`/prescreens/${id}/review`, {
        method: "POST",
        body: { decision, note: note || undefined },
      }),
    onSuccess: () => {
      toast("Review saved");
      qc.invalidateQueries({ queryKey: ["prescreens"] });
      qc.invalidateQueries({ queryKey: ["prescreen", id] });
    },
    onError: toastError,
  });
  const d = q.data;
  if (!d) return <p className="mt-3 text-sm text-muted-foreground">Loading...</p>;
  return (
    <div className="mt-3 space-y-3 text-sm">
      {d.summary && <p>{d.summary}</p>}
      {d.score && (
        <div className="rounded-lg bg-accent/40 p-3">
          <p className="font-semibold">
            Match {d.score.match} (a score from software, a person decides)
          </p>
          <p className="text-xs text-muted-foreground">
            Model {d.score.model_version}, criteria version {d.score.rubric_version},{" "}
            {when(d.score.scored_at)}
          </p>
          <ul className="mt-1 space-y-1">
            {(d.score.criteria ?? []).map((c: any) => (
              <li key={c.key}>
                {c.label}: {c.score ?? "not enough evidence"}
                {c.evidence?.[0] ? (
                  <span className="text-muted-foreground"> "{c.evidence[0].quote}"</span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}
      {d.flags.length > 0 && (
        <ul className="list-disc pl-5">
          {d.flags.map((f: any, i: number) => (
            <li key={i}>
              <strong>{f.label}</strong>: {f.reason}
            </li>
          ))}
        </ul>
      )}
      <ol className="space-y-2">
        {d.answers.map((a: any) => (
          <li key={a.idx}>
            <p className="font-semibold">{a.question}</p>
            <p className="text-muted-foreground">
              {a.answer}{" "}
              {a.mode !== "text" && (
                <Badge variant="muted">{a.mode === "voice" ? "voice call" : "voice note"}</Badge>
              )}
            </p>
          </li>
        ))}
      </ol>
      {canManage && d.status === "completed" && d.review_status === "pending" && (
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Note (needed if you disagree)">
            <Input value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <Button size="sm" onClick={() => decide.mutate("accepted")}>
            Accept the result
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!note}
            onClick={() => decide.mutate("overridden")}
          >
            I disagree
          </Button>
        </div>
      )}
    </div>
  );
}

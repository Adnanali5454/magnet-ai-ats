import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, EyeOff, Search } from "lucide-react";
import { toast, toastError } from "@/components/ats/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { app } from "@/lib/app-api";
import type { Moment, TranscriptView } from "@/lib/transcripts-types";
import { fmtClock } from "./bits";

const KIND: Record<string, string> = {
  strength: "Strength",
  concern: "Concern",
  topic: "Topic",
  question: "Question",
  commitment: "Commitment",
};
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Splits text around the search words and the quoted moment so they can be marked. */
function Marked({ text, words }: { text: string; words: string[] }) {
  if (!words.length) return <>{text}</>;
  const re = new RegExp(`(${words.map(esc).join("|")})`, "gi");
  return (
    <>
      {text.split(re).map((p, i) =>
        i % 2 ? (
          <mark key={i} className="rounded bg-warning/40 px-0.5 text-foreground">
            {p}
          </mark>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}

/**
 * The transcript with speakers and time stamps, key moments marked, a find box, and (for managers) the tools: fix who is who, fetch now, upload a
 * phone recording, record phone consent, delete. The words are shown as plain text only: nothing in a transcript is ever run or followed.
 */
export function TranscriptViewer({
  interviewId,
  canManage,
  at,
}: {
  interviewId: string;
  canManage: boolean;
  at?: number;
}) {
  const qc = useQueryClient();
  const view = useQuery({
    queryKey: ["transcript", interviewId],
    queryFn: () => app<TranscriptView>(`/interviews/${interviewId}/transcript`),
  });
  const [find, setFind] = useState("");
  const v = view.data;
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["transcript", interviewId] });
    qc.invalidateQueries({ queryKey: ["insights", interviewId] });
  };
  const moments = useMemo(() => (v?.highlights ?? []) as Moment[], [v?.highlights]);
  const bySeg = useMemo(() => new Map(moments.map((m) => [m.seg, m])), [moments]);
  const words = find.trim().length >= 2 ? find.trim().split(/\s+/) : [];
  const jumped = useRef(false);
  useEffect(() => {
    if (!v || at === undefined || jumped.current) return;
    const s = v.segments.find((x) => x.startMs >= at) ?? v.segments[v.segments.length - 1];
    if (s) document.getElementById(`seg-${s.idx}`)?.scrollIntoView({ block: "center" });
    jumped.current = true;
  }, [v, at]);

  const fetchNow = useMutation({
    mutationFn: () =>
      app<{ status: string; message?: string }>(`/interviews/${interviewId}/transcript/fetch`, {
        method: "POST",
        body: {},
      }),
    onSuccess: (r) => {
      toast(r.status === "ready" ? "Transcript fetched" : (r.message ?? r.status));
      refresh();
    },
    onError: toastError,
  });
  const del = useMutation({
    mutationFn: () => app(`/transcripts/${v!.transcript!.id}/delete`, { method: "POST", body: {} }),
    onSuccess: () => {
      toast("Transcript, AI notes and AI draft deleted");
      refresh();
    },
    onError: toastError,
  });
  const speakers = useMutation({
    mutationFn: (map: Record<string, string>) =>
      app(`/transcripts/${v!.transcript!.id}/speakers`, { method: "PUT", body: { map } }),
    onSuccess: refresh,
    onError: toastError,
  });
  const consent = useMutation({
    mutationFn: (b: { agreed: boolean; evidence: string }) =>
      app(`/interviews/${interviewId}/recording-consent`, { method: "POST", body: b }),
    onSuccess: () => {
      toast("Consent recorded");
      refresh();
    },
    onError: toastError,
  });
  const [evidence, setEvidence] = useState("");
  const upload = useMutation({
    mutationFn: async (f: File) => {
      const buf = new Uint8Array(await f.arrayBuffer());
      let bin = "";
      for (let i = 0; i < buf.length; i += 0x8000)
        bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return app(`/interviews/${interviewId}/transcript/upload`, {
        method: "POST",
        body: { filename: f.name, content_type: f.type || "audio/mpeg", data_base64: btoa(bin) },
      });
    },
    onSuccess: () => {
      toast("Transcript made from the upload");
      refresh();
    },
    onError: toastError,
  });

  if (view.isError)
    return <p className="text-sm text-muted-foreground">{(view.error as Error).message}</p>;
  if (!v) return <p className="text-sm text-muted-foreground">Loading the transcript...</p>;

  return (
    <div className="space-y-4" data-testid="transcript-viewer">
      <p className="rounded-lg bg-secondary p-3 text-sm" data-testid="consent-line">
        {v.consent.allowed
          ? `Recording: the candidate agreed${v.consent.room_answer === true ? " (confirmed again at the start)" : ""}.`
          : v.consent.reason}
      </p>
      {v.candidate.blinded && (
        <p className="flex items-center gap-2 rounded-lg bg-accent/60 p-2 text-xs">
          <EyeOff className="size-4" /> Blind mode is on for this job: the name is hidden in the
          words below as well.
        </p>
      )}
      {v.manipulation_flags.length > 0 && (
        <div
          role="alert"
          className="rounded-lg border border-pole/40 bg-pole/10 p-3 text-sm"
          data-testid="manipulation-flag"
        >
          <p className="flex items-center gap-2 font-semibold text-pole-text">
            <AlertTriangle className="size-4" /> Manipulation attempt: someone tried to give the AI
            instructions inside the conversation
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            The AI never saw these sentences. Nobody was marked down. A person decides what it
            means.
          </p>
          <ul className="mt-2 space-y-1">
            {v.manipulation_flags.map((f) => (
              <li key={f.id} className="rounded bg-card p-2 font-mono text-xs">
                {f.excerpt}
              </li>
            ))}
          </ul>
        </div>
      )}

      {v.status === "none" ||
      v.status === "pending" ||
      v.status === "failed" ||
      v.status === "deleted" ? (
        <section className="surface-card space-y-3 p-4">
          <h2 className="font-display text-base font-semibold">
            {v.status === "pending"
              ? "Waiting for the transcript"
              : v.status === "failed"
                ? "No transcript could be fetched"
                : "No transcript yet"}
          </h2>
          {v.waiting && (
            <p className="text-sm">
              {v.waiting.message}
              {v.waiting.next_attempt_at
                ? ` Next try: ${new Date(v.waiting.next_attempt_at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}.`
                : ""}
            </p>
          )}
          {v.status === "none" && (
            <p className="text-sm text-muted-foreground">
              Transcripts of Meet, Teams and LMS live room interviews arrive by themselves after
              the interview, when the candidate agreed to recording.
            </p>
          )}
          {canManage && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={fetchNow.isPending || !v.consent.allowed}
                onClick={() => fetchNow.mutate()}
              >
                Ask the meeting provider now
              </Button>
              <label className="inline-flex">
                <span
                  className={`inline-flex h-8 cursor-pointer items-center rounded-lg border px-3 text-xs font-semibold ${!v.consent.allowed ? "pointer-events-none opacity-50" : "hover:bg-accent"}`}
                >
                  Upload audio or video
                </span>
                <input
                  type="file"
                  accept="audio/*,video/*,text/plain"
                  className="sr-only"
                  disabled={!v.consent.allowed}
                  data-testid="upload-input"
                  onChange={(e) => e.target.files?.[0] && upload.mutate(e.target.files[0])}
                />
              </label>
            </div>
          )}
          {canManage && !v.consent.allowed && !v.consent.recording_enabled && (
            <div className="space-y-2 rounded-lg border p-3">
              <p className="text-sm font-semibold">
                Phone interview? Record what the candidate said about recording
              </p>
              <Input
                value={evidence}
                onChange={(e) => setEvidence(e.target.value)}
                placeholder="For example: said yes on the call at the start, noted by me"
              />
              <Button
                size="sm"
                disabled={evidence.trim().length < 10 || consent.isPending}
                onClick={() => consent.mutate({ agreed: true, evidence })}
              >
                The candidate said yes
              </Button>
            </div>
          )}
        </section>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            <span>
              {v.transcript!.source_label} · {v.segments.length} turns ·{" "}
              {fmtClock((v.transcript!.duration_sec ?? 0) * 1000)}
              {v.transcript!.stt_provider === "mock" ? " · mock speech to text" : ""} · kept until{" "}
              {v.transcript!.retention_until?.slice(0, 10)}
            </span>
            <label className="relative ml-auto">
              <Search className="pointer-events-none absolute left-2 top-2 size-4 text-muted-foreground" />
              <Input
                aria-label="Find in this transcript"
                className="h-8 w-52 pl-8"
                placeholder="Find in this transcript"
                value={find}
                onChange={(e) => setFind(e.target.value)}
              />
            </label>
          </div>
          {canManage && (
            <details className="rounded-lg border p-3 text-sm">
              <summary className="cursor-pointer font-semibold">Who is who</summary>
              <ul className="mt-2 space-y-1">
                {Object.entries(v.transcript!.speaker_map).map(([label, role]) => (
                  <li key={label} className="flex items-center justify-between gap-2">
                    <span>{label}</span>
                    <select
                      aria-label={`Role of ${label}`}
                      className="h-8 rounded-lg border border-input bg-card px-2 text-sm"
                      value={role}
                      onChange={(e) => speakers.mutate({ [label]: e.target.value })}
                    >
                      <option value="interviewer">Interviewer</option>
                      <option value="candidate">Candidate</option>
                      <option value="other">Other</option>
                    </select>
                  </li>
                ))}
              </ul>
              <Button
                className="mt-3"
                size="sm"
                variant="ghost"
                onClick={() =>
                  window.confirm(
                    "Delete this transcript, the AI notes and the AI draft? Human scorecards stay.",
                  ) && del.mutate()
                }
              >
                Delete this transcript
              </Button>
            </details>
          )}
          <ol className="space-y-2" aria-label="Transcript">
            {v.segments.map((s) => {
              const m = bySeg.get(s.idx);
              return (
                <li
                  key={s.idx}
                  id={`seg-${s.idx}`}
                  className={`rounded-xl border p-3 text-sm ${m ? "border-primary/50 bg-accent/30" : "bg-card"}`}
                >
                  <p className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span className="font-mono">{fmtClock(s.startMs)}</span>
                    <span className="font-semibold text-foreground">{s.speaker ?? "Unknown"}</span>
                    <span>
                      {s.speakerRole === "interviewer"
                        ? "interviewer"
                        : s.speakerRole === "candidate"
                          ? "candidate"
                          : ""}
                    </span>
                    {m && (
                      <span className="rounded-full bg-primary/15 px-2 py-0.5 font-semibold text-primary-text">
                        {KIND[m.kind] ?? m.kind}: {m.label}
                      </span>
                    )}
                  </p>
                  <p className="whitespace-pre-wrap">
                    <Marked text={s.text} words={words} />
                  </p>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </div>
  );
}

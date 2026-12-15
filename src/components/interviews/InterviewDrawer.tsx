import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { app } from "@/lib/app-api";
import {
  PROVIDER_NAMES,
  TYPE_LABELS,
  type InterviewType,
  type MeetingProvider,
} from "@/lib/interviews";
import type { InterviewDetail, SlotsResult } from "@/lib/interviews-types";
import { StatusBadge, fmtTime } from "./bits";

/** One interview in a side sheet: who, when, link, and the staff actions (move, cancel, done, no show, resend). */
export function InterviewDrawer({
  id,
  canManage,
  onClose,
}: {
  id: string | null;
  canManage: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const iv = useQuery({
    queryKey: ["interview", id],
    queryFn: () => app<InterviewDetail>(`/interviews/${id}`),
    enabled: !!id,
  });
  const [moving, setMoving] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const d = iv.data;
  const slots = useQuery({
    queryKey: ["iv-move-slots", id],
    queryFn: () =>
      app<SlotsResult>("/interviews/slots", {
        method: "POST",
        body: {
          duration_min: d!.duration_min,
          participants: d!.participants.filter((p) => p.role !== "observer").map((p) => p.user_id),
          exclude_interview_id: d!.id,
          limit: 24,
        },
      }),
    enabled: moving && !!d,
  });
  const done = () => {
    qc.invalidateQueries({ queryKey: ["interviews"] });
    qc.invalidateQueries({ queryKey: ["interview", id] });
  };
  const act = useMutation({
    mutationFn: (a: { path: string; body?: unknown; ok: string }) =>
      app(`/interviews/${id}/${a.path}`, { method: "POST", body: a.body ?? {} }),
    onSuccess: (_r, a) => {
      toast(a.ok);
      setMoving(false);
      setCancelling(false);
      done();
    },
    onError: toastError,
  });

  return (
    <Dialog open={!!id} onOpenChange={(o) => !o && onClose()}>
      <DialogContent side="right" className="overflow-y-auto p-5" data-testid="interview-drawer">
        <DialogTitle className="pr-6 font-display text-lg font-semibold">
          {d ? `${d.candidate.name}` : "Interview"}
        </DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground">
          {d
            ? `${d.job.title} · ${TYPE_LABELS[d.type as InterviewType] ?? d.type} · round ${d.round}`
            : "Loading"}
        </DialogDescription>
        {d && (
          <div className="mt-4 space-y-4 text-sm">
            <div className="flex items-center gap-2">
              <StatusBadge status={d.status} />
              <span>{fmtTime(d.starts_at, d.timezone)}</span>
            </div>
            <dl className="grid grid-cols-[7rem_1fr] gap-y-1">
              <dt className="text-muted-foreground">Panel</dt>
              <dd>{d.participants.map((p) => p.name).join(", ") || "Nobody yet"}</dd>
              <dt className="text-muted-foreground">Meeting</dt>
              <dd>
                {PROVIDER_NAMES[d.provider as MeetingProvider] ?? d.provider}
                {d.meeting_url && (
                  <>
                    {" "}
                    <a
                      className="font-semibold text-primary-text underline"
                      href={d.meeting_url}
                      rel="noreferrer"
                      target="_blank"
                    >
                      open
                    </a>
                  </>
                )}
              </dd>
              <dt className="text-muted-foreground">Recording</dt>
              <dd>{d.recording_enabled ? "Candidate agreed" : "Off (no consent)"}</dd>
              {d.location && (
                <>
                  <dt className="text-muted-foreground">Where</dt>
                  <dd>{d.location}</dd>
                </>
              )}
              <dt className="text-muted-foreground">Changes</dt>
              <dd>
                {d.reschedule_count} of {d.max_reschedules} used
              </dd>
            </dl>
            <div className="flex flex-wrap gap-2">
              <Button asChild size="sm">
                <Link to="/interviews/$interviewId" params={{ interviewId: d.id }}>
                  Open panel kit and scorecard
                </Link>
              </Button>
              {canManage && d.schedule_link && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    navigator.clipboard
                      ?.writeText(d.schedule_link!)
                      .then(() => toast("Link copied"))
                  }
                >
                  Copy candidate link
                </Button>
              )}
            </div>
            {canManage && !["cancelled", "completed"].includes(d.status) && (
              <div className="flex flex-wrap gap-2 border-t pt-3">
                <Button size="sm" variant="outline" onClick={() => setMoving(!moving)}>
                  Move
                </Button>
                {d.status === "scheduled" && (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => act.mutate({ path: "complete", ok: "Marked done" })}
                    >
                      Mark done
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        act.mutate({
                          path: "no-show",
                          body: { who: "candidate" },
                          ok: "Marked as a no show. A follow up is on its way.",
                        })
                      }
                    >
                      Candidate did not come
                    </Button>
                  </>
                )}
                {d.schedule_link && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => act.mutate({ path: "resend-link", ok: "Link sent again" })}
                  >
                    Send link again
                  </Button>
                )}
                <Button size="sm" variant="ghost" onClick={() => setCancelling(!cancelling)}>
                  Cancel interview
                </Button>
              </div>
            )}
            {moving && (
              <div data-testid="move-slots">
                <p className="mb-1 font-semibold">Pick a new time</p>
                {slots.isFetching && (
                  <p className="text-xs text-muted-foreground">Looking at calendars...</p>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {(slots.data?.slots ?? []).slice(0, 24).map((s) => (
                    <button
                      key={s.starts_at}
                      className="h-8 rounded-lg border bg-card px-2 text-xs font-semibold hover:bg-accent"
                      onClick={() =>
                        act.mutate({ path: "book", body: { starts_at: s.starts_at }, ok: "Moved" })
                      }
                    >
                      {fmtTime(s.starts_at)}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {cancelling && (
              <div className="space-y-2 rounded-lg border p-3">
                <Input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Reason (optional)"
                />
                <Button
                  size="sm"
                  variant="pole"
                  onClick={() =>
                    act.mutate({
                      path: "cancel",
                      body: { reason },
                      ok: "Cancelled. The candidate was told.",
                    })
                  }
                >
                  Yes, cancel it
                </Button>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

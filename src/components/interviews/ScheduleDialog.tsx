import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { Field, Select } from "@/components/ats/ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { app, qs } from "@/lib/app-api";
import {
  INTERVIEW_TYPES,
  ONLINE_TYPES,
  PROVIDERS,
  PROVIDER_NAMES,
  TYPE_LABELS,
  type InterviewType,
} from "@/lib/interviews";
import type { InterviewDetail, InterviewerRow, SlotsResult } from "@/lib/interviews-types";
import { fmtTime } from "./bits";

type Role = "off" | "lead" | "panelist" | "pool";
interface AppHit {
  id: string;
  full_name: string;
  job_title: string;
}

/**
 * Schedule an interview: pick the application, the type, the panel (required people or a round robin pool), see the times when everyone is free,
 * and either send the candidate a link, offer several times, or book one now. The dry run is a "Check" button that says what would happen.
 */
export function ScheduleDialog({
  open,
  onOpenChange,
  applicationId,
  applicationLabel,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  applicationId?: string;
  applicationLabel?: string;
}) {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<AppHit | null>(
    applicationId
      ? { id: applicationId, full_name: applicationLabel ?? "Candidate", job_title: "" }
      : null,
  );
  const [type, setType] = useState<InterviewType>("video");
  const [duration, setDuration] = useState(45);
  const [provider, setProvider] = useState<(typeof PROVIDERS)[number]>("manual");
  const [mode, setMode] = useState<"self_schedule" | "propose" | "fixed">("self_schedule");
  const [roles, setRoles] = useState<Record<string, Role>>({});
  const [meetingUrl, setMeetingUrl] = useState("");
  const [location, setLocation] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [result, setResult] = useState<InterviewDetail | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setResult(null);
      setNote(null);
    }
  }, [open]);

  const hits = useQuery({
    queryKey: ["iv-app-search", q],
    queryFn: () => app<AppHit[]>(`/applications${qs({ q, status: "active", limit: 8 })}`),
    enabled: open && !picked && q.trim().length >= 2,
  });
  const people = useQuery({
    queryKey: ["interviewers"],
    queryFn: () => app<{ items: InterviewerRow[] }>("/interviewers"),
    enabled: open,
  });

  const required = Object.entries(roles)
    .filter(([, r]) => r === "lead" || r === "panelist")
    .map(([id]) => id);
  const pool = Object.entries(roles)
    .filter(([, r]) => r === "pool")
    .map(([id]) => id);
  const wantsTimes = mode !== "self_schedule";
  const slots = useQuery({
    queryKey: ["iv-slots", required, pool, duration],
    queryFn: () =>
      app<SlotsResult>("/interviews/slots", {
        method: "POST",
        body: { duration_min: duration, participants: required, pool, pool_size: 1, limit: 60 },
      }),
    enabled: open && wantsTimes && required.length + pool.length > 0,
  });
  const byDay = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const s of slots.data?.slots ?? []) {
      const k = fmtTime(s.starts_at).split(",")[0];
      m.set(k, [...(m.get(k) ?? []), s.starts_at]);
    }
    return [...m.entries()];
  }, [slots.data]);

  const body = () => ({
    application_id: picked?.id,
    type,
    duration_min: duration,
    provider: ONLINE_TYPES.includes(type) ? provider : "manual",
    mode,
    participants: required.map((id) => ({
      user_id: id,
      role: roles[id] === "lead" ? "lead" : "panelist",
    })),
    pool,
    pool_size: 1,
    ...(mode === "fixed" ? { start: chosen[0] } : {}),
    ...(mode === "propose" ? { slots: chosen } : {}),
    ...(meetingUrl ? { meeting_url: meetingUrl } : {}),
    ...(location ? { location } : {}),
  });
  const ready =
    !!picked &&
    required.length + pool.length > 0 &&
    (mode === "self_schedule" || (mode === "fixed" ? chosen.length === 1 : chosen.length > 0));

  const check = useMutation({
    mutationFn: () =>
      app<{ would?: string; warnings?: string[] }>("/interviews", {
        method: "POST",
        body: { ...body(), dry_run: true },
      }),
    onSuccess: (r) => setNote(r.would ?? "Everything looks fine."),
    onError: toastError,
  });
  const create = useMutation({
    mutationFn: () => app<InterviewDetail>("/interviews", { method: "POST", body: body() }),
    onSuccess: (r) => {
      setResult(r);
      qc.invalidateQueries({ queryKey: ["interviews"] });
      toast("Interview created");
    },
    onError: toastError,
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[88vh] max-w-2xl overflow-y-auto"
        data-testid="schedule-dialog"
      >
        <DialogTitle className="font-display text-lg font-semibold">
          Schedule an interview
        </DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground">
          Nothing is sent until you press Create. The candidate chooses a time that suits the whole
          panel.
        </DialogDescription>
        {result ? (
          <div className="mt-4 space-y-3" data-testid="schedule-result">
            <p className="font-semibold">
              {result.status === "scheduled"
                ? `Booked for ${fmtTime(result.starts_at)}`
                : "Invite sent to the candidate"}
            </p>
            {result.schedule_link && (
              <div className="flex gap-2">
                <Input
                  readOnly
                  value={result.schedule_link}
                  aria-label="Self-schedule link"
                  onFocus={(e) => e.currentTarget.select()}
                />
                <Button
                  variant="outline"
                  onClick={() =>
                    navigator.clipboard
                      ?.writeText(result.schedule_link!)
                      .then(() => toast("Link copied"))
                  }
                >
                  Copy
                </Button>
              </div>
            )}
            <Button onClick={() => onOpenChange(false)}>Done</Button>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            <div>
              {picked ? (
                <p className="flex items-center justify-between rounded-lg bg-accent/50 px-3 py-2 text-sm">
                  <span>
                    <strong>{picked.full_name}</strong>{" "}
                    {picked.job_title && `for ${picked.job_title}`}
                  </span>
                  {!applicationId && (
                    <button className="text-xs underline" onClick={() => setPicked(null)}>
                      Change
                    </button>
                  )}
                </p>
              ) : (
                <>
                  <Field label="Candidate">
                    <Input
                      value={q}
                      onChange={(e) => setQ(e.target.value)}
                      placeholder="Search by name or skill"
                      data-testid="app-search"
                    />
                  </Field>
                  <ul className="mt-1 space-y-1">
                    {(hits.data ?? []).map((h) => (
                      <li key={h.id}>
                        <button
                          className="w-full rounded-lg border px-3 py-2 text-left text-sm hover:bg-accent"
                          onClick={() => setPicked(h)}
                        >
                          {h.full_name}{" "}
                          <span className="text-muted-foreground">· {h.job_title}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Type">
                <Select value={type} onChange={(e) => setType(e.target.value as InterviewType)}>
                  {INTERVIEW_TYPES.filter((t) => t !== "walk_in").map((t) => (
                    <option key={t} value={t}>
                      {TYPE_LABELS[t]}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Minutes">
                <Input
                  type="number"
                  min={10}
                  max={480}
                  value={duration}
                  onChange={(e) => setDuration(Number(e.target.value) || 45)}
                />
              </Field>
              {ONLINE_TYPES.includes(type) && (
                <Field label="Meeting link from">
                  <Select
                    value={provider}
                    onChange={(e) => setProvider(e.target.value as typeof provider)}
                  >
                    {PROVIDERS.map((p) => (
                      <option key={p} value={p}>
                        {PROVIDER_NAMES[p]}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
            </div>
            {provider === "manual" && ONLINE_TYPES.includes(type) && (
              <Field
                label="Meeting link"
                hint="Needed to book a time now. For the other choices you can add it later."
              >
                <Input
                  value={meetingUrl}
                  onChange={(e) => setMeetingUrl(e.target.value)}
                  placeholder="https://"
                />
              </Field>
            )}
            {type === "onsite" && (
              <Field label="Where">
                <Input value={location} onChange={(e) => setLocation(e.target.value)} />
              </Field>
            )}

            <fieldset>
              <legend className="mb-1 text-sm font-semibold">Panel</legend>
              <p className="mb-2 text-xs text-muted-foreground">
                Required people must all be free. People in the round robin pool share the load: one
                of them is picked.
              </p>
              <ul className="max-h-44 space-y-1 overflow-y-auto" data-testid="panel-list">
                {(people.data?.items ?? []).map((p) => (
                  <li key={p.user_id} className="flex items-center justify-between gap-2 text-sm">
                    <span className="min-w-0 truncate">
                      {p.name}{" "}
                      <span className="text-xs text-muted-foreground">
                        {p.interviews_this_week}/{p.max_per_week} this week
                      </span>
                    </span>
                    <Select
                      className="h-8 w-40"
                      aria-label={`Role of ${p.name}`}
                      value={roles[p.user_id] ?? "off"}
                      onChange={(e) => setRoles({ ...roles, [p.user_id]: e.target.value as Role })}
                    >
                      <option value="off">Not on the panel</option>
                      <option value="lead">Lead</option>
                      <option value="panelist">Panelist</option>
                      <option value="pool">Round robin pool</option>
                    </Select>
                  </li>
                ))}
              </ul>
            </fieldset>

            <fieldset>
              <legend className="mb-1 text-sm font-semibold">How to pick the time</legend>
              <div className="flex flex-wrap gap-2 text-sm">
                {(
                  [
                    ["self_schedule", "Let the candidate choose"],
                    ["propose", "Offer a few times"],
                    ["fixed", "Book a time now"],
                  ] as const
                ).map(([k, l]) => (
                  <label key={k} className="flex items-center gap-2 rounded-lg border px-3 py-1.5">
                    <input
                      type="radio"
                      name="mode"
                      checked={mode === k}
                      onChange={() => {
                        setMode(k);
                        setChosen([]);
                      }}
                    />
                    {l}
                  </label>
                ))}
              </div>
            </fieldset>

            {wantsTimes && (
              <div data-testid="slot-suggestions">
                <p className="mb-1 text-sm font-semibold">Times when the panel is free</p>
                {required.length + pool.length === 0 && (
                  <p className="text-xs text-muted-foreground">Choose the panel first.</p>
                )}
                {slots.isFetching && (
                  <p className="text-xs text-muted-foreground">Looking at calendars...</p>
                )}
                {slots.data?.warnings?.map((w) => (
                  <p key={w} className="text-xs text-warning-text">
                    {w}
                  </p>
                ))}
                {byDay.slice(0, 6).map(([day, list]) => (
                  <div key={day} className="mb-2">
                    <p className="text-xs font-semibold text-muted-foreground">{day}</p>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {list.map((iso) => {
                        const on = chosen.includes(iso);
                        return (
                          <button
                            key={iso}
                            type="button"
                            aria-pressed={on}
                            data-testid="suggested-slot"
                            onClick={() =>
                              setChosen(
                                mode === "fixed"
                                  ? [iso]
                                  : on
                                    ? chosen.filter((c) => c !== iso)
                                    : [...chosen, iso].slice(0, 20),
                              )
                            }
                            className={`h-8 rounded-lg border px-2 text-xs font-semibold ${on ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-accent"}`}
                          >
                            {fmtTime(iso).split(", ").pop()}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {note && (
              <p className="rounded-lg bg-secondary p-3 text-sm" role="status">
                {note}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                disabled={!ready || check.isPending}
                onClick={() => check.mutate()}
              >
                Check first
              </Button>
              <Button
                disabled={!ready || create.isPending}
                onClick={() => create.mutate()}
                data-testid="create-interview"
              >
                {create.isPending ? "Creating..." : "Create"}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

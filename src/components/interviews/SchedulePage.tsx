import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";

interface Info {
  company: string;
  job_title: string;
  type_label: string;
  type: string;
  round: number;
  status: string;
  duration_min: number;
  timezone: string;
  starts_at: string | null;
  ends_at: string | null;
  meeting_url: string | null;
  location: string | null;
  due_at: string | null;
  panel: { name: string; role: string }[];
  recording: {
    label: string;
    body: string;
    agreed: boolean;
    room_answer: boolean | null;
    room_window_open: boolean;
  };
  can_book: boolean;
  can_reschedule: boolean;
  can_cancel: boolean;
  reschedules_left: number;
  reschedule_cutoff_hours: number;
  cancel_cutoff_hours: number;
}
interface Slot {
  starts_at: string;
  ends_at: string;
}

async function call<T>(token: string, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/interviews/public/${token}${path}`, {
    ...init,
    headers: { "content-type": "application/json" },
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? "Something went wrong. Please try again.");
  return body;
}

const fmt = (iso: string, tz: string, o: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-IN", { timeZone: tz, ...o }).format(new Date(iso));
const dayKey = (iso: string, tz: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(iso));

function icsFor(info: Info) {
  if (!info.starts_at || !info.ends_at) return "";
  const z = (s: string) => new Date(s).toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Magnet//Interview//EN",
    "BEGIN:VEVENT",
    `UID:${z(info.starts_at)}-${info.job_title.replace(/\W/g, "")}@magnet`,
    `DTSTAMP:${z(new Date().toISOString())}`,
    `DTSTART:${z(info.starts_at)}`,
    `DTEND:${z(info.ends_at)}`,
    `SUMMARY:${info.type_label} for ${info.job_title} at ${info.company}`,
    info.meeting_url ? `URL:${info.meeting_url}` : "",
    "END:VEVENT",
    "END:VCALENDAR",
  ]
    .filter(Boolean)
    .join("\r\n");
}

export function SchedulePage({ token }: { token: string }) {
  const [info, setInfo] = useState<Info | null>(null);
  const [slots, setSlots] = useState<Slot[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [consent, setConsent] = useState<"yes" | "no" | null>(null);
  const [changing, setChanging] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [local, setLocal] = useState(false);
  const [days, setDays] = useState(4);
  const [done, setDone] = useState<"booked" | "rescheduled" | "cancelled" | null>(null);

  const load = useCallback(async () => {
    try {
      setInfo(await call<Info>(token, ""));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    }
  }, [token]);
  useEffect(() => {
    void load();
  }, [load]);

  const pickMode = !!info && (info.status === "requested" || info.status === "no_show");
  const needsSlots = !!info && ((pickMode && info.can_book) || (changing && info.can_reschedule));
  useEffect(() => {
    if (!needsSlots) return;
    let live = true;
    call<{ slots: Slot[] }>(token, "/slots")
      .then((r) => live && setSlots(r.slots))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [needsSlots, token]);

  const browserTz = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);
  const tz = info ? (local ? browserTz : info.timezone) : "Asia/Kolkata";
  const tzDiffers = !!info && browserTz !== info.timezone;
  const tzShort = (iso: string) => fmt(iso, tz, { timeZoneName: "short" }).split(" ").pop();

  const byDay = useMemo(() => {
    const m = new Map<string, Slot[]>();
    for (const s of slots ?? []) {
      const k = dayKey(s.starts_at, tz);
      m.set(k, [...(m.get(k) ?? []), s]);
    }
    return [...m.entries()];
  }, [slots, tz]);

  async function book() {
    if (!picked || !consent || !info) return;
    setBusy(true);
    setError(null);
    try {
      const wasBooked = info.status === "scheduled";
      const next = await call<Info>(token, "/book", {
        method: "POST",
        body: JSON.stringify({ starts_at: picked, recording_consent: consent === "yes" }),
      });
      setInfo(next);
      setDone(wasBooked ? "rescheduled" : "booked");
      setChanging(false);
      setPicked(null);
      setSlots(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }
  async function roomAnswer(agree: boolean) {
    setBusy(true);
    setError(null);
    try {
      await call(token, "/room-consent", { method: "POST", body: JSON.stringify({ agree }) });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }
  async function cancel() {
    setBusy(true);
    setError(null);
    try {
      setInfo(await call<Info>(token, "/cancel", { method: "POST", body: "{}" }));
      setDone("cancelled");
      setConfirmCancel(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }
  function download() {
    if (!info) return;
    const url = URL.createObjectURL(new Blob([icsFor(info)], { type: "text/calendar" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "interview.ics";
    a.click();
    URL.revokeObjectURL(url);
  }

  const shell = (children: React.ReactNode) => (
    <main className="mx-auto flex min-h-screen w-full max-w-xl flex-col px-4 py-6 sm:py-10">
      <p className="text-sm font-semibold text-primary-text">Magnet</p>
      {children}
      <p className="mt-8 text-xs text-muted-foreground">
        This private link is only for you. Please do not share it.
      </p>
    </main>
  );

  if (!info)
    return shell(
      error ? (
        <section aria-live="polite" className="mt-6 rounded-xl border bg-card p-5">
          <h1 className="font-display text-xl font-semibold">We could not open this link</h1>
          <p className="mt-2 text-sm" data-testid="schedule-error">
            {error}
          </p>
        </section>
      ) : (
        <p className="mt-6 text-sm text-muted-foreground" aria-live="polite">
          Loading your interview...
        </p>
      ),
    );

  const scheduled = info.status === "scheduled";
  const showPicker = (pickMode && info.can_book) || (changing && info.can_reschedule);

  return shell(
    <>
      <h1 className="mt-3 font-display text-2xl font-semibold" data-testid="schedule-title">
        {info.type_label} for {info.job_title}
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {info.company} · {info.duration_min} minutes
        {info.round > 1 ? ` · round ${info.round}` : ""}
      </p>
      {info.panel.length > 0 && (
        <p className="mt-1 text-sm text-muted-foreground">
          You will meet {info.panel.map((p) => p.name).join(", ")}.
        </p>
      )}

      <div aria-live="polite" className="mt-4">
        {error && (
          <p
            role="alert"
            className="rounded-lg border border-destructive/40 bg-card p-3 text-sm text-destructive"
            data-testid="schedule-error"
          >
            {error}
          </p>
        )}
        {done === "cancelled" && (
          <p className="rounded-lg bg-secondary p-3 text-sm">
            Your interview is cancelled. Thank you for telling us.
          </p>
        )}
      </div>

      {scheduled && !showPicker && info.starts_at && (
        <section
          className="mt-4 rounded-xl border bg-card p-5"
          data-testid="schedule-confirmed"
          aria-labelledby="conf-h"
        >
          <h2 id="conf-h" className="font-display text-lg font-semibold">
            {done === "rescheduled"
              ? "Your new time is booked"
              : done === "booked"
                ? "You are booked"
                : "Your interview"}
          </h2>
          <p className="mt-2 text-lg" data-testid="confirmed-time">
            {fmt(info.starts_at, info.timezone, { weekday: "long", day: "numeric", month: "long" })}
            ,{" "}
            {fmt(info.starts_at, info.timezone, {
              hour: "numeric",
              minute: "2-digit",
              timeZoneName: "short",
            })}
          </p>
          {info.meeting_url && (
            <p className="mt-2 text-sm">
              Join here:{" "}
              <a
                className="font-semibold text-primary-text underline"
                href={info.meeting_url}
                rel="noreferrer"
              >
                meeting link
              </a>
            </p>
          )}
          {info.location && <p className="mt-2 text-sm">Where: {info.location}</p>}
          <p className="mt-2 text-sm text-muted-foreground">
            {info.recording.agreed
              ? "You said yes to recording."
              : "You said no to recording. Nothing will be recorded."}
          </p>
          {info.recording.agreed &&
            info.recording.room_window_open &&
            info.recording.room_answer === null && (
              <div
                className="mt-4 rounded-lg border p-3"
                role="group"
                aria-label="Recording at the start"
                data-testid="room-consent"
              >
                <p className="text-sm font-semibold">Before you join: can we record?</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  You said yes when you booked. Please confirm now. If you say no, nothing is
                  recorded and anything saved is deleted.
                </p>
                <div className="mt-2 flex gap-2">
                  <Button disabled={busy} onClick={() => roomAnswer(true)} data-testid="room-yes">
                    Yes, record
                  </Button>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => roomAnswer(false)}
                    data-testid="room-no"
                  >
                    No, do not record
                  </Button>
                </div>
              </div>
            )}
          {info.recording.room_answer !== null && (
            <p className="mt-2 text-sm text-muted-foreground">
              {info.recording.room_answer
                ? "You confirmed recording."
                : "You said no at the start. Nothing is recorded."}
            </p>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <Button variant="outline" onClick={download}>
              Add to calendar
            </Button>
            {info.can_reschedule && (
              <Button variant="outline" onClick={() => setChanging(true)} data-testid="reschedule">
                Change the time
              </Button>
            )}
            {info.can_cancel && !confirmCancel && (
              <Button variant="ghost" onClick={() => setConfirmCancel(true)} data-testid="cancel">
                Cancel
              </Button>
            )}
          </div>
          {!info.can_reschedule && (
            <p className="mt-3 text-xs text-muted-foreground">
              To change this online you need more than {info.reschedule_cutoff_hours} hours before
              the start and a change left. Otherwise please write to the team.
            </p>
          )}
          {confirmCancel && (
            <div
              className="mt-4 rounded-lg border p-3"
              role="alertdialog"
              aria-label="Cancel the interview"
            >
              <p className="text-sm font-semibold">Cancel this interview?</p>
              <div className="mt-2 flex gap-2">
                <Button variant="pole" disabled={busy} onClick={cancel} data-testid="cancel-yes">
                  Yes, cancel
                </Button>
                <Button variant="ghost" onClick={() => setConfirmCancel(false)}>
                  Keep it
                </Button>
              </div>
            </div>
          )}
        </section>
      )}

      {info.status === "cancelled" && done !== "cancelled" && (
        <p className="mt-4 rounded-xl border bg-card p-5 text-sm">
          This interview was cancelled. Ask the team for a new link.
        </p>
      )}
      {info.status === "completed" && (
        <p className="mt-4 rounded-xl border bg-card p-5 text-sm">
          This interview is done. Thank you.
        </p>
      )}

      {showPicker && (
        <section className="mt-4" aria-labelledby="pick-h">
          <h2 id="pick-h" className="font-display text-lg font-semibold">
            {changing ? "Pick a new time" : "Pick a time that suits you"}
          </h2>
          {tzDiffers && (
            <label className="mt-2 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={local} onChange={(e) => setLocal(e.target.checked)} />
              Show times in my time zone ({browserTz})
            </label>
          )}
          {slots === null && (
            <p className="mt-3 text-sm text-muted-foreground">Finding open times...</p>
          )}
          {slots !== null && byDay.length === 0 && (
            <p className="mt-3 rounded-lg bg-secondary p-3 text-sm" data-testid="no-slots">
              No open times right now. Please write to the team and we will find one with you.
            </p>
          )}
          {byDay.slice(0, days).map(([day, list]) => (
            <div
              key={day}
              className="mt-4"
              role="radiogroup"
              aria-label={fmt(list[0].starts_at, tz, {
                weekday: "long",
                day: "numeric",
                month: "long",
              })}
            >
              <p className="text-sm font-semibold">
                {fmt(list[0].starts_at, tz, { weekday: "long", day: "numeric", month: "short" })}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {list.map((s) => (
                  <button
                    key={s.starts_at}
                    type="button"
                    role="radio"
                    aria-checked={picked === s.starts_at}
                    data-testid="slot"
                    onClick={() => setPicked(s.starts_at)}
                    className={`h-11 min-w-[5.5rem] rounded-lg border px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
                      picked === s.starts_at
                        ? "border-primary bg-primary text-primary-foreground"
                        : "bg-card hover:bg-accent"
                    }`}
                  >
                    {fmt(s.starts_at, tz, { hour: "numeric", minute: "2-digit" })}
                  </button>
                ))}
              </div>
            </div>
          ))}
          {byDay.length > days && (
            <Button variant="ghost" className="mt-3" onClick={() => setDays(days + 4)}>
              Show more days
            </Button>
          )}
          {slots && slots.length > 0 && (
            <p className="mt-2 text-xs text-muted-foreground">
              Times are in {tzShort(slots[0].starts_at)}.
            </p>
          )}

          {picked && (
            <fieldset className="mt-5 rounded-xl border bg-card p-4">
              <legend className="px-1 text-sm font-semibold">Can we record this interview?</legend>
              <p className="text-sm text-muted-foreground">{info.recording.body}</p>
              <div className="mt-3 flex flex-col gap-2 text-sm">
                <label className="flex items-start gap-2">
                  <input
                    type="radio"
                    name="rec"
                    className="mt-1"
                    checked={consent === "yes"}
                    onChange={() => setConsent("yes")}
                    data-testid="consent-yes"
                  />
                  {info.recording.label}
                </label>
                <label className="flex items-start gap-2">
                  <input
                    type="radio"
                    name="rec"
                    className="mt-1"
                    checked={consent === "no"}
                    onChange={() => setConsent("no")}
                    data-testid="consent-no"
                  />
                  No, please do not record. I still want the interview.
                </label>
              </div>
            </fieldset>
          )}
          <div className="mt-4 flex gap-2">
            <Button
              size="lg"
              disabled={!picked || !consent || busy}
              onClick={book}
              data-testid="confirm-booking"
            >
              {busy ? "Booking..." : changing ? "Confirm the new time" : "Confirm"}
            </Button>
            {changing && (
              <Button size="lg" variant="ghost" onClick={() => setChanging(false)}>
                Back
              </Button>
            )}
          </div>
        </section>
      )}

      {info.due_at && (
        <p className="mt-4 text-sm">
          Please send your work by{" "}
          {fmt(info.due_at, info.timezone, { dateStyle: "long", timeStyle: "short" })}.
        </p>
      )}
    </>,
  );
}

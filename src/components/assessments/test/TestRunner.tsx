/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * The candidate's test page (public, no login). The link is the key. The server owns the clock: this page only shows it.
 * Autosave with a sequence number, retry when offline, integrity signals only when the test has them on and the candidate agreed.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { TYPE_LABELS, type QuestionType } from "@/lib/assessments";
import { TestApiError, tapi, type TestInfo, type TestQuestion, type TestState } from "./api";
import { answerInput } from "./inputs";

const fmt = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h ? `${h}:` : ""}${String(m).padStart(h ? 2 : 1, "0")}:${String(s % 60).padStart(2, "0")}`;
};

export function TestRunner({ token }: { token: string }) {
  const [info, setInfo] = useState<TestInfo | null>(null);
  const [state, setState] = useState<TestState | null>(null);
  const [fatal, setFatal] = useState<{ title: string; text: string } | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const i = await tapi<TestInfo>(token, "");
      setInfo(i);
      if (i.status !== "not_started") setState(await tapi<TestState>(token, "/state"));
    } catch (e: any) {
      setFatal(
        e.status === 410
          ? { title: "This link has expired", text: "Please ask the recruiter for a new link." }
          : e.status === 404
            ? {
                title: "We could not find this test",
                text: "Check that you opened the whole link from your message, or ask the recruiter for a new one.",
              }
            : { title: "Something went wrong", text: e.message },
      );
    } finally {
      setLoading(false);
    }
  }, [token]);
  useEffect(() => {
    void load();
  }, [load]);

  if (loading)
    return (
      <Shell>
        <p role="status">Loading your test...</p>
      </Shell>
    );
  if (fatal || !info)
    return (
      <Shell>
        <h1 className="text-2xl font-bold">{fatal?.title ?? "Something went wrong"}</h1>
        <p className="mt-2">{fatal?.text}</p>
      </Shell>
    );
  if (!state)
    return (
      <Shell title={info.assessment.name}>
        <Intro token={token} info={info} onStarted={setState} />
      </Shell>
    );
  if (state.status !== "in_progress") return <Done state={state} info={info} />;
  return <Taking token={token} info={info} initial={state} onState={setState} />;
}

function Shell({ children, title }: { children: React.ReactNode; title?: string }) {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:rounded focus:bg-card focus:p-2"
      >
        Skip to the test
      </a>
      <header className="border-b border-input bg-card">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-3">
          <span className="font-display text-lg font-bold">Magnet</span>
          {title && <span className="truncate pl-3 text-sm text-muted-foreground">{title}</span>}
        </div>
      </header>
      <main id="main" className="mx-auto max-w-3xl px-4 py-6" tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}

function Intro({
  token,
  info,
  onStarted,
}: {
  token: string;
  info: TestInfo;
  onStarted(s: TestState): void;
}) {
  const a = info.assessment;
  const [agree, setAgree] = useState(false);
  const [cam, setCam] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const total = a.time_limit_min ?? a.sections.reduce((n, s) => n + (s.time_limit_min ?? 0), 0);
  async function start() {
    setBusy(true);
    setErr("");
    try {
      const device = [navigator.userAgent, screen.width, screen.height, navigator.language].join(
        "|",
      );
      onStarted(
        await tapi<TestState>(token, "/start", {
          body: {
            consent: a.integrity_enabled ? { integrity: agree, webcam: cam } : undefined,
            device,
          },
        }),
      );
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-bold">
        {info.candidate_first_name ? `Hi ${info.candidate_first_name}, ` : ""}
        {a.name}
      </h1>
      {a.description && <p>{a.description}</p>}
      <ul className="list-disc space-y-1 pl-5">
        {a.mode === "take_home" ? (
          <li>
            This is a take-home task. You can leave and come back until{" "}
            <strong>{new Date(info.expires_at).toLocaleString()}</strong>.
          </li>
        ) : (
          <li>
            {total ? (
              <>
                You have <strong>{total} minutes</strong>
                {info.extra_time_pct
                  ? ` (this includes ${info.extra_time_pct}% extra time that was set up for you)`
                  : ""}
                . The clock runs on our server, so closing the page does not pause it.
              </>
            ) : (
              "The test is timed."
            )}
          </li>
        )}
        {a.sections.length > 1 && (
          <li>
            There are {a.sections.length} sections
            {a.sections.some((s) => s.time_limit_min)
              ? ". Some have their own timer, and you cannot go back to a finished section"
              : ""}
            .
          </li>
        )}
        <li>
          Your answers are saved as you go. You can use any device, but please stay on one browser.
        </li>
        <li>A person reads your results. A score alone never decides.</li>
      </ul>
      {a.integrity_enabled && (
        <fieldset className="rounded-lg border border-input bg-card p-4">
          <legend className="px-1 font-semibold">How this test is monitored</legend>
          <p className="text-sm">
            This test records when you switch to another tab or window, when you paste text, and how
            long each question takes. A recruiter sees these as signals next to your result. They
            are never used to fail you on their own. Your answers are never read aloud or shared
            outside the hiring team.
          </p>
          <label className="mt-3 flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-1 size-5"
              checked={agree}
              onChange={(e) => setAgree(e.target.checked)}
            />
            <span>I have read this and I agree to start the test.</span>
          </label>
          {a.webcam_enabled && (
            <label className="mt-2 flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-1 size-5"
                checked={cam}
                onChange={(e) => setCam(e.target.checked)}
              />
              <span>
                Optional: I allow a small camera picture every minute to check that a person is
                present. Pictures are deleted after 30 days. If you do not tick this, you can still
                take the test.
              </span>
            </label>
          )}
        </fieldset>
      )}
      <p className="text-sm text-muted-foreground">
        Need more time or a different set up because of a disability? Do not start yet: reply to the
        recruiter and they can give you extra time.
      </p>
      {err && (
        <p role="alert" className="text-pole-text">
          {err}
        </p>
      )}
      <Button size="lg" disabled={busy || (a.integrity_enabled && !agree)} onClick={start}>
        {busy ? "Starting..." : "Start the test"}
      </Button>
    </div>
  );
}

function Done({ state, info }: { state: TestState; info: TestInfo }) {
  return (
    <Shell title={info.assessment.name}>
      <h1 className="text-2xl font-bold">Thank you, your test is submitted</h1>
      <p className="mt-2">
        {state.status === "time_up" || state.status === "auto_submitted"
          ? "Time ran out, so we submitted what you had written. "
          : ""}
        The hiring team will read your answers and get back to you. You can close this page.
      </p>
    </Shell>
  );
}

interface Pending {
  answer: Record<string, any>;
  seq: number;
  spent: number;
}

function Taking({
  token,
  info,
  initial,
  onState,
}: {
  token: string;
  info: TestInfo;
  initial: TestState;
  onState(s: TestState): void;
}) {
  const [state, setStateLocal] = useState(initial);
  const setState = (s: TestState) => {
    setStateLocal(s);
    onState(s);
  };
  const offset = useRef(new Date(initial.server_now).getTime() - Date.now());
  const [tick, setTick] = useState(Date.now());
  const [answers, setAnswers] = useState<Record<string, Record<string, any>>>(() =>
    Object.fromEntries(
      initial.sections.flatMap((s) => s.questions).map((q) => [q.id, q.answer ?? {}]),
    ),
  );
  const seqs = useRef<Record<string, number>>(
    Object.fromEntries(initial.sections.flatMap((s) => s.questions).map((q) => [q.id, q.seq ?? 0])),
  );
  const pending = useRef<Record<string, Pending>>({});
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const openedAt = useRef<number>(Date.now());
  const [save, setSave] = useState<"saved" | "saving" | "offline">("saved");
  const [sec, setSec] = useState(initial.current_section);
  const [qi, setQi] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const live = useRef<HTMLDivElement>(null);
  const warned = useRef<Set<number>>(new Set());

  const section =
    state.sections[state.sequential ? state.current_section : sec] ?? state.sections[0];
  const qs = section.questions;
  const q: TestQuestion | undefined = qs[Math.min(qi, qs.length - 1)];

  // the server clock: now() on this page is corrected by the offset we measured
  useEffect(() => {
    const t = setInterval(() => setTick(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  const nowMs = tick + offset.current;
  const total = new Date(state.deadline_at).getTime() - nowMs;
  const secLeft = state.section_deadline_at
    ? new Date(state.section_deadline_at).getTime() - nowMs
    : null;
  const left = secLeft != null ? Math.min(secLeft, total) : total;

  const flush = useCallback(
    async (qid: string, keepalive = false) => {
      const p = pending.current[qid];
      if (!p) return;
      delete pending.current[qid];
      setSave("saving");
      try {
        const r = await tapi<{ saved: boolean; finished?: boolean }>(token, `/answers/${qid}`, {
          method: "PUT",
          body: { answer: p.answer, seq: p.seq, time_spent_ms: p.spent },
          keepalive,
        });
        void r;
        setSave(Object.keys(pending.current).length ? "saving" : "saved");
      } catch (e: any) {
        if (e instanceof TestApiError && e.status === 0) {
          pending.current[qid] = pending.current[qid] ?? p;
          setSave("offline");
          timers.current[qid] = setTimeout(() => void flush(qid), 4000);
        } else if (
          e instanceof TestApiError &&
          ["time_up", "submitted", "section_time_up", "section_closed"].includes(e.code)
        ) {
          await refresh();
        } else setMsg(e.message);
      }
    },
    [token], // eslint-disable-line react-hooks/exhaustive-deps
  );

  async function refresh() {
    try {
      const s = await tapi<TestState>(token, "/state");
      offset.current = new Date(s.server_now).getTime() - Date.now();
      setState(s);
      if (s.sequential) {
        setSec(s.current_section);
        setQi(0);
      }
    } catch {
      /* keep what we have */
    }
  }

  function change(qid: string, next: Record<string, any>) {
    setAnswers((a) => ({ ...a, [qid]: next }));
    const seq = (seqs.current[qid] = (seqs.current[qid] ?? 0) + 1);
    const spent = Math.min(600_000, Date.now() - openedAt.current);
    openedAt.current = Date.now();
    const prev = pending.current[qid];
    pending.current[qid] = { answer: next, seq, spent: (prev?.spent ?? 0) + spent };
    setSave("saving");
    clearTimeout(timers.current[qid]);
    timers.current[qid] = setTimeout(() => void flush(qid), 700);
  }

  async function flushAll(keepalive = false) {
    for (const id of Object.keys(pending.current)) {
      clearTimeout(timers.current[id]);
      await flush(id, keepalive);
    }
  }

  // integrity signals: only when the test has them on and the candidate agreed (the server drops them otherwise)
  const events = useRef<any[]>([]);
  const addEvent = useCallback(
    (type: string, data?: Record<string, unknown>, qid?: string) => {
      if (!state.integrity.enabled) return;
      events.current.push({ type, at: new Date().toISOString(), question_id: qid, data });
    },
    [state.integrity.enabled],
  );
  useEffect(() => {
    if (!state.integrity.enabled) return;
    const on = (t: string, fn: (e: any) => void) => (
      window.addEventListener(t, fn),
      () => window.removeEventListener(t, fn)
    );
    const offs = [
      on("blur", () => addEvent("blur")),
      on("focus", () => addEvent("focus")),
      on("offline", () => addEvent("offline")),
      on("online", () => addEvent("online")),
      on("contextmenu", () => addEvent("context_menu")),
      on("copy", () => addEvent("copy")),
      on("cut", () => addEvent("cut")),
    ];
    const vis = () => addEvent(document.hidden ? "hidden" : "visible");
    document.addEventListener("visibilitychange", vis);
    const fs = () => !document.fullscreenElement && addEvent("fullscreen_exit");
    document.addEventListener("fullscreenchange", fs);
    const send = setInterval(() => {
      const batch = events.current.splice(0, 100);
      if (batch.length)
        void tapi(token, "/events", { body: { events: batch } }).catch(() =>
          events.current.unshift(...batch),
        );
    }, 5000);
    return () => {
      offs.forEach((f) => f());
      document.removeEventListener("visibilitychange", vis);
      document.removeEventListener("fullscreenchange", fs);
      clearInterval(send);
    };
  }, [state.integrity.enabled, token, addEvent]);

  // optional webcam picture every minute, only when the candidate agreed
  useEffect(() => {
    if (!state.integrity.webcam) return;
    let stream: MediaStream | null = null;
    let stopped = false;
    const video = document.createElement("video");
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { width: 320, height: 240 } });
        video.srcObject = stream;
        await video.play();
      } catch {
        return;
      }
      const shoot = async () => {
        if (stopped || !stream) return;
        const c = document.createElement("canvas");
        c.width = 240;
        c.height = 180;
        c.getContext("2d")!.drawImage(video, 0, 0, 240, 180);
        let faces: number | undefined;
        try {
          const FD = (window as any).FaceDetector;
          if (FD) faces = (await new FD().detect(c)).length;
        } catch {
          faces = undefined;
        }
        await tapi(token, "/snapshot", {
          body: {
            image: c.toDataURL("image/jpeg", 0.5),
            face_present: faces == null ? null : faces > 0,
            faces,
          },
        }).catch(() => undefined);
      };
      void shoot();
      const t = setInterval(shoot, 60_000);
      stream!.getTracks()[0].addEventListener("ended", () => clearInterval(t));
    })();
    return () => {
      stopped = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [state.integrity.webcam, token]);

  // leaving the page: send what we have
  useEffect(() => {
    const bye = () => {
      void flushAll(true);
      const batch = events.current.splice(0, 100);
      if (batch.length)
        void tapi(token, "/events", { body: { events: batch }, keepalive: true }).catch(
          () => undefined,
        );
    };
    window.addEventListener("pagehide", bye);
    const vis = () => document.hidden && bye();
    document.addEventListener("visibilitychange", vis);
    return () => {
      window.removeEventListener("pagehide", bye);
      document.removeEventListener("visibilitychange", vis);
    };
  });

  // time up: the server decides, we just ask it for the new state
  const timeUp = left <= 0;
  useEffect(() => {
    if (!timeUp) return;
    const t = setTimeout(async () => {
      await flushAll();
      await refresh();
    }, 1500);
    return () => clearTimeout(t);
  }, [timeUp]); // eslint-disable-line react-hooks/exhaustive-deps

  // gentle spoken warnings at 5 and 1 minutes
  useEffect(() => {
    for (const m of [5, 1]) {
      if (left > 0 && left <= m * 60_000 && !warned.current.has(m)) {
        warned.current.add(m);
        if (live.current) live.current.textContent = `${m} minute${m > 1 ? "s" : ""} left`;
      }
    }
  }, [left]);

  async function submit() {
    setBusy(true);
    setMsg("");
    try {
      await flushAll();
      const batch = events.current.splice(0, 200);
      if (batch.length)
        await tapi(token, "/events", { body: { events: batch } }).catch(() => undefined);
      await tapi(token, "/submit", { body: {} });
      await refresh();
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  }
  async function nextSection() {
    setBusy(true);
    try {
      await flushAll();
      setState(await tapi<TestState>(token, "/next-section", { body: {} }));
      setSec((s) => s + 1);
      setQi(0);
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  }

  const isLastSection =
    (state.sequential ? state.current_section : sec) >= state.sections.length - 1;
  const answered = useMemo(
    () =>
      new Set(
        Object.entries(answers)
          .filter(([, a]) =>
            Object.values(a).some((v) =>
              Array.isArray(v)
                ? v.length > 0
                : typeof v === "string"
                  ? v.trim().length > 0
                  : v != null && v !== false,
            ),
          )
          .map(([k]) => k),
      ),
    [answers],
  );
  const Input = q ? answerInput(q) : null;
  const done = state.sections.flatMap((s) => s.questions);
  const unanswered = done.filter((x) => !answered.has(x.id)).length;

  if (state.status !== "in_progress") return <Done state={state} info={info} />;
  return (
    <Shell title={state.assessment.name}>
      <div ref={live} className="sr-only" role="status" aria-live="polite" />
      <div className="sticky top-0 z-10 -mx-4 mb-4 border-b border-input bg-card/95 px-4 py-2 backdrop-blur">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm" aria-live="off">
            {state.sections.length > 1
              ? `Section ${(state.sequential ? state.current_section : sec) + 1} of ${state.sections.length}: ${section.title}`
              : section.title}
          </p>
          <p className="text-right text-sm">
            <span
              role="timer"
              aria-label="Time left"
              className={`font-mono text-lg font-bold ${left < 60_000 ? "text-pole-text" : ""}`}
            >
              {state.mode === "take_home"
                ? new Date(state.deadline_at).toLocaleDateString()
                : fmt(left)}
            </span>
            <span className="ml-3 text-xs text-muted-foreground" role="status">
              {save === "saved"
                ? "All saved"
                : save === "saving"
                  ? "Saving..."
                  : "Offline: will save when you are back"}
            </span>
          </p>
        </div>
      </div>

      {confirm ? (
        <div className="space-y-4" role="alertdialog" aria-labelledby="sub-h">
          <h2 id="sub-h" className="text-xl font-bold">
            Submit your test?
          </h2>
          <p>
            {unanswered
              ? `${unanswered} question${unanswered > 1 ? "s are" : " is"} not answered. `
              : "You answered every question. "}
            After you submit, you cannot change your answers.
          </p>
          <div className="flex gap-2">
            <Button variant="pole" disabled={busy} onClick={submit}>
              {busy ? "Submitting..." : "Yes, submit"}
            </Button>
            <Button variant="outline" onClick={() => setConfirm(false)}>
              Keep working
            </Button>
          </div>
        </div>
      ) : q ? (
        <div className="grid gap-5 md:grid-cols-[1fr_auto]">
          <section aria-labelledby="qt">
            <p className="text-sm text-muted-foreground">
              Question {qi + 1} of {qs.length} · {TYPE_LABELS[q.type as QuestionType] ?? q.type} ·{" "}
              {q.points} point{q.points === 1 ? "" : "s"}
            </p>
            <h2 id="qt" className="mb-3 mt-1 text-xl font-bold" tabIndex={-1}>
              {q.title}
            </h2>
            {q.content.scenario && (
              <p className="mb-3 whitespace-pre-wrap rounded-lg bg-muted p-3">
                {q.content.scenario}
              </p>
            )}
            {q.content.exhibit && (
              <p className="mb-3 whitespace-pre-wrap rounded-lg bg-muted p-3 text-sm">
                {q.content.exhibit}
              </p>
            )}
            {(q.content.prompt ?? "") && (
              <p className="mb-4 whitespace-pre-wrap text-base">{q.content.prompt}</p>
            )}
            {Input && (
              <div key={q.id}>
                {Input({
                  q,
                  token,
                  value: answers[q.id] ?? {},
                  disabled: timeUp,
                  onChange: (n) => change(q.id, n),
                  onPaste: (chars) => addEvent("paste", { chars }, q.id),
                })}
              </div>
            )}
            <div className="mt-6 flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={qi === 0}
                onClick={() => (void flushAll(), setQi(qi - 1), (openedAt.current = Date.now()))}
              >
                Previous
              </Button>
              {qi < qs.length - 1 ? (
                <Button
                  onClick={() => (void flushAll(), setQi(qi + 1), (openedAt.current = Date.now()))}
                >
                  Next
                </Button>
              ) : isLastSection ? (
                <Button variant="pole" onClick={async () => (await flushAll(), setConfirm(true))}>
                  Review and submit
                </Button>
              ) : (
                <Button disabled={busy} onClick={nextSection}>
                  {state.sequential ? "Finish this section and continue" : "Next section"}
                </Button>
              )}
            </div>
            {msg && (
              <p role="alert" className="mt-3 text-pole-text">
                {msg}
              </p>
            )}
          </section>
          <nav aria-label="Questions" className="md:w-44">
            <ol className="flex flex-wrap gap-2 md:grid md:grid-cols-4">
              {qs.map((x, i) => (
                <li key={x.id}>
                  <button
                    type="button"
                    className={`size-10 rounded-lg border text-sm font-semibold ${i === qi ? "border-primary bg-primary text-primary-foreground" : answered.has(x.id) ? "border-success bg-success/15" : "border-input bg-card"}`}
                    aria-current={i === qi ? "step" : undefined}
                    aria-label={`Question ${i + 1}${answered.has(x.id) ? ", answered" : ", not answered"}`}
                    onClick={() => (void flushAll(), setQi(i), (openedAt.current = Date.now()))}
                  >
                    {i + 1}
                  </button>
                </li>
              ))}
            </ol>
            {!state.sequential && state.sections.length > 1 && (
              <div className="mt-3 space-y-1">
                {state.sections.map((s, i) => (
                  <button
                    key={s.section_id}
                    type="button"
                    className={`block w-full rounded px-2 py-1 text-left text-sm ${i === sec ? "bg-accent font-semibold" : ""}`}
                    onClick={() => (setSec(i), setQi(0))}
                  >
                    {s.title}
                  </button>
                ))}
              </div>
            )}
          </nav>
        </div>
      ) : (
        <p>This section has no questions.</p>
      )}
    </Shell>
  );
}

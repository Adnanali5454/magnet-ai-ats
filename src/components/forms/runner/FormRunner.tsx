import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  allQuestions,
  isRequired,
  nextStep,
  normaliseAnswer,
  recall,
  walk,
} from "@/lib/forms/logic";
import { detectLanguage, LANGUAGE_NAMES, localize, uiText } from "@/lib/forms/i18n";
import { sanitiseCss } from "@/lib/forms/css";
import { themeStyle } from "@/lib/forms/theme";
import type { Answers, FormDefinition, Question } from "@/lib/forms/types";
import { RunnerError, type RunnerClient } from "./client";
import { renderInput, optionsOf } from "./inputs";
import "./forms.css";

export interface RunnerProps {
  def: FormDefinition;
  client: RunnerClient;
  slug: string;
  variant?: "A" | "B";
  hidden: Record<string, string>;
  prefill?: Answers;
  resume?: {
    token: string;
    answers: Answers;
    current?: string | null;
    locale?: string | null;
  } | null;
  lang?: string;
  minutes?: number;
  linkedinImport?: boolean;
  captcha?: boolean;
  preview?: boolean;
  embed?: boolean;
}

const STORE = (slug: string) => `mf:${slug}`;
const safe = {
  get(k: string) {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string) {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* private mode */
    }
  },
  del(k: string) {
    try {
      localStorage.removeItem(k);
    } catch {
      /* private mode */
    }
  },
};

export function FormRunner(p: RunnerProps) {
  const { def: raw, client, slug, preview = false } = p;
  const [lang, setLang] = useState(() =>
    detectLanguage(raw, [
      p.lang,
      p.resume?.locale ?? undefined,
      ...(typeof navigator !== "undefined" ? navigator.languages : []),
    ]),
  );
  const def = useMemo(() => localize(raw, lang), [raw, lang]);
  const t = useMemo(() => uiText(raw, lang), [raw, lang]);
  const [answers, setAnswers] = useState<Answers>(() => ({
    ...(p.prefill ?? {}),
    ...(p.resume?.answers ?? {}),
  }));
  const [stage, setStage] = useState<"welcome" | "q" | "end">(
    p.resume || !def.welcome.enabled ? "q" : "welcome",
  );
  const [current, setCurrent] = useState<string | null>(p.resume?.current ?? null);
  const [dir, setDir] = useState<"fwd" | "back">("fwd");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"" | "saving" | "saved">("");
  const [sending, setSending] = useState(false);
  const [endingId, setEndingId] = useState<string | null>(null);
  const [score, setScore] = useState<number | undefined>();
  const [hp, setHp] = useState("");
  const [cap, setCap] = useState("");
  const token = useRef<string | null>(p.resume?.token ?? null);
  const visited = useRef<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const qbox = useRef<HTMLDivElement>(null);
  const one = def.layout === "one_per_page";
  const w = useMemo(
    () => walk(def, answers, p.hidden, { lenient: !one }),
    [def, answers, p.hidden, one],
  );
  const wl = useMemo(
    () => walk(def, answers, p.hidden, { lenient: true }),
    [def, answers, p.hidden],
  );
  const css = useMemo(() => sanitiseCss(def.theme.customCss).css, [def.theme.customCss]);
  const byId = useMemo(() => new Map(allQuestions(def).map((q) => [q.id, q])), [def]);

  const top = useMemo(() => (one ? w.path : wl.path), [one, w, wl]);
  const idx = Math.max(0, current ? top.indexOf(current) : 0);
  const curId = top[idx] ?? top[0];
  const rc = (s: string) => recall(s, def, w.ctx);

  // ---- saving ------------------------------------------------------------------------------------------------------------------
  const body = useCallback(
    () => ({
      token: token.current ?? undefined,
      variant: p.variant,
      answers,
      hidden: p.hidden,
      current: curId,
      visited: visited.current,
      locale: lang,
      website: hp || undefined,
    }),
    [answers, p.hidden, p.variant, curId, lang, hp],
  );
  const latest = useRef(body);
  latest.current = body;
  const saveNow = useCallback(async () => {
    if (preview) return;
    setSaveState("saving");
    try {
      const r = await client.save(latest.current());
      if (r.token && r.token !== token.current) {
        token.current = r.token;
        safe.set(STORE(slug), r.token);
      }
      setSaveState("saved");
    } catch (e) {
      setSaveState("");
      if (e instanceof RunnerError && e.status === 410) setBanner(e.message);
    }
  }, [client, preview, slug]);
  const touched = useRef(false);
  useEffect(() => {
    if (!touched.current || preview) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void saveNow(), 600);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [answers, saveNow, preview]);
  useEffect(() => {
    const hide = () => {
      if (touched.current && !preview && document.visibilityState === "hidden")
        client.beacon?.(latest.current());
    };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, [client, preview]);
  const ensureToken = useCallback(async () => {
    if (!token.current) await saveNow();
    if (!token.current) throw new Error(t("error"));
    return token.current;
  }, [saveNow, t]);

  useEffect(() => {
    if (stage === "q" && curId && !visited.current.includes(curId)) visited.current.push(curId);
    qbox.current?.focus({ preventScroll: true });
  }, [curId, stage]);

  const set = (q: Question, v: unknown) => {
    touched.current = true;
    setAnswers((a) => {
      const n = { ...a };
      if (v === undefined) delete n[q.id];
      else n[q.id] = v;
      return n;
    });
    setErrors((e) => {
      if (!e[q.id]) return e;
      const n = { ...e };
      delete n[q.id];
      return n;
    });
  };

  // ---- checking one screen ---------------------------------------------------------------------------------------------------
  const check = (qs: Question[]): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const q of qs) {
      const v = answers[q.id];
      const r = normaliseAnswer(q, v);
      if (!r.ok) out[q.id] = r.error;
      else if (
        isRequired(q, w.ctx) &&
        (r.value === undefined ||
          (q.type === "legal" && r.value !== true) ||
          (q.type === "matrix" &&
            (q.rows ?? []).some((x) => !(r.value as Record<string, unknown>)?.[x.id])))
      )
        out[q.id] = q.type === "legal" ? t("required") : t("required");
    }
    return out;
  };
  const screenQs = (id: string): Question[] => {
    const q = byId.get(id);
    if (!q) return [];
    return q.type === "group"
      ? (q.children ?? []).filter((c) =>
          walk(def, answers, p.hidden, { lenient: true }).counted.includes(c.id),
        )
      : [q];
  };

  const finish = async () => {
    if (preview) {
      const s = walk(def, answers, p.hidden);
      setEndingId(s.ending?.id ?? def.endings[0].id);
      setScore(s.score);
      setStage("end");
      return;
    }
    setSending(true);
    setBanner(null);
    try {
      const r = await client.submit({ ...latest.current(), captchaToken: cap || undefined });
      safe.del(STORE(slug));
      setEndingId(r.ending);
      setScore(r.score);
      setStage("end");
    } catch (e) {
      if (e instanceof RunnerError) {
        const probs = e.problems ?? (e.field ? [{ id: e.field, error: e.message }] : []);
        if (probs.length) {
          const m: Record<string, string> = {};
          for (const x of probs) m[x.id] = x.error;
          setErrors(m);
          const first = probs[0].id;
          const parent = def.questions.find(
            (q) => q.id === first || q.children?.some((c) => c.id === first),
          );
          if (one && parent) {
            setDir("back");
            setCurrent(parent.id);
          }
        }
        setBanner(e.message);
      } else setBanner(t("error"));
    } finally {
      setSending(false);
    }
  };

  const next = async () => {
    if (stage !== "q" || !curId) return;
    const errs = check(screenQs(curId));
    if (Object.keys(errs).length) {
      setErrors(errs);
      return;
    }
    setErrors({});
    if (timer.current) clearTimeout(timer.current);
    if (!preview && touched.current) void saveNow();
    const step = nextStep(def, answers, p.hidden, curId);
    if (step.kind === "question") {
      setDir("fwd");
      setCurrent(step.id);
    } else if (step.kind === "ending") await finish();
  };
  const nextRef = useRef(next);
  nextRef.current = next;
  const back = () => {
    if (idx > 0) {
      setDir("back");
      setCurrent(top[idx - 1]);
      setErrors({});
    } else if (def.welcome.enabled && !p.resume) setStage("welcome");
  };
  const submitAll = async () => {
    const errs = check(w.path.flatMap(screenQs));
    if (Object.keys(errs).length) {
      setErrors(errs);
      setBanner(null);
      document.getElementById(`${Object.keys(errs)[0]}-input`)?.focus();
      return;
    }
    await finish();
  };

  // ---- keyboard ---------------------------------------------------------------------------------------------------------------
  const onKey = (e: React.KeyboardEvent) => {
    const el = e.target as HTMLElement;
    const tag = el.tagName;
    if (stage === "welcome" && e.key === "Enter") {
      e.preventDefault();
      setStage("q");
      return;
    }
    if (stage !== "q" || !one || !curId) return;
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      tag !== "TEXTAREA" &&
      tag !== "BUTTON" &&
      tag !== "SELECT" &&
      tag !== "A"
    ) {
      e.preventDefault();
      void next();
      return;
    }
    if (e.key === "Enter" && tag === "TEXTAREA" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void next();
      return;
    }
    if (
      tag === "INPUT" ||
      tag === "TEXTAREA" ||
      tag === "SELECT" ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey
    )
      return;
    const q = byId.get(curId);
    if (!q || !/^[a-z]$/i.test(e.key)) return;
    if (q.type === "yes_no") {
      if (e.key.toLowerCase() === "y") {
        set(q, true);
        setTimeout(() => void nextRef.current(), 250);
      }
      if (e.key.toLowerCase() === "n") {
        set(q, false);
        setTimeout(() => void nextRef.current(), 250);
      }
      return;
    }
    if (q.type === "multiple_choice" || q.type === "picture_choice") {
      const o = optionsOf(q)[e.key.toLowerCase().charCodeAt(0) - 97];
      if (!o) return;
      e.preventDefault();
      el.ownerDocument
        .getElementById(`${q.id}-input`)
        ?.querySelectorAll<HTMLButtonElement>("button")
        [e.key.toLowerCase().charCodeAt(0) - 97]?.click();
    }
  };

  const L = def.languages.length > 1 && (
    <label className="mf-lang">
      <span className="mf-sr">{t("language")}</span>
      <select value={lang} onChange={(e) => setLang(e.target.value)}>
        {def.languages.map((l) => (
          <option key={l} value={l}>
            {LANGUAGE_NAMES[l] ?? l}
          </option>
        ))}
      </select>
    </label>
  );

  const total = Math.max(1, wl.path.length);
  const pct =
    stage === "end"
      ? 100
      : stage === "welcome"
        ? 0
        : Math.round((Math.max(0, wl.path.indexOf(curId ?? "")) / total) * 100);
  const bg = def.theme.backgroundImage
    ? { backgroundImage: `url("${def.theme.backgroundImage}")` }
    : undefined;
  const ending = def.endings.find((e) => e.id === endingId) ?? def.endings[0];

  useEffect(() => {
    if (
      stage === "end" &&
      ending?.redirectUrl &&
      /^https:\/\//i.test(ending.redirectUrl) &&
      !preview
    ) {
      const id = setTimeout(() => {
        window.location.href = ending.redirectUrl!;
      }, 3500);
      return () => clearTimeout(id);
    }
  }, [stage, ending, preview]);

  const renderQ = (q: Question, inGroup = false) => {
    const id = `${q.id}-input`;
    const err = errors[q.id];
    const descId = `${q.id}-d`;
    const errId = `${q.id}-e`;
    const hasDesc = !!q.description;
    const describedBy =
      [hasDesc ? descId : "", err ? errId : ""].filter(Boolean).join(" ") || undefined;
    if (q.type === "statement")
      return (
        <div key={q.id} className="mf-q">
          <h2 className="mf-title" id={`${q.id}-t`}>
            {rc(q.title)}
          </h2>
          {q.description && (
            <p className="mf-desc" id={descId}>
              {rc(q.description)}
            </p>
          )}
        </div>
      );
    return (
      <div
        key={q.id}
        className={`mf-q${inGroup ? " mf-in-group" : ""}`}
        role="group"
        aria-labelledby={`${q.id}-t`}
      >
        <label
          className="mf-title"
          id={`${q.id}-t`}
          htmlFor={
            [
              "short_text",
              "long_text",
              "email",
              "number",
              "website",
              "date",
              "dropdown",
              "linkedin_import",
              "phone",
            ].includes(q.type)
              ? id
              : undefined
          }
        >
          {rc(q.title)}
          {isRequired(q, w.ctx) ? (
            <span className="mf-req" aria-hidden="true">
              {" "}
              *
            </span>
          ) : null}
          {isRequired(q, w.ctx) ? <span className="mf-sr"> ({t("required")})</span> : null}
        </label>
        {q.description && (
          <p className="mf-desc" id={descId}>
            {rc(q.description)}
          </p>
        )}
        {renderInput({
          q,
          value: answers[q.id],
          onChange: (v) => set(q, v),
          onPick: one && !inGroup ? () => setTimeout(() => void nextRef.current(), 280) : undefined,
          t,
          id,
          invalid: !!err,
          describedBy,
          client,
          ensureToken,
          linkedinImport: !!p.linkedinImport,
          preview,
        })}
        {err && (
          <p className="mf-error" id={errId} role="alert">
            {err}
          </p>
        )}
      </div>
    );
  };

  const themeVars = themeStyle(def.theme) as React.CSSProperties;
  return (
    <div
      ref={root}
      className={`mf-root mf-${one ? "one" : "all"}${p.embed ? " mf-embed" : ""}`}
      style={{ ...themeVars, ...bg }}
      onKeyDown={onKey}
      data-stage={stage}
    >
      {css && <style dangerouslySetInnerHTML={{ __html: css }} />}
      {def.theme.backgroundVideo && !preview && (
        <video
          className="mf-bgvideo"
          src={def.theme.backgroundVideo}
          autoPlay
          muted
          loop
          playsInline
          aria-hidden="true"
        />
      )}
      <div
        className="mf-bar"
        role="progressbar"
        aria-label={t("progress")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        hidden={!def.progressBar || stage === "welcome"}
      >
        <div className="mf-bar-fill" style={{ width: `${pct}%` }} />
      </div>
      <header className="mf-head">
        {def.theme.logoUrl && <img className="mf-logo" src={def.theme.logoUrl} alt="" />}
        {L}
      </header>
      <main className="mf-main" id="mf-main">
        {preview && <p className="mf-preview">Preview: nothing is saved or sent.</p>}
        {banner && (
          <p className="mf-banner" role="alert">
            {banner}
          </p>
        )}
        {p.resume && stage === "q" && !touched.current && (
          <p className="mf-banner mf-info" role="status">
            <strong>{t("resumeTitle")}.</strong> {t("resumeText")}
          </p>
        )}
        {stage === "welcome" && (
          <section className="mf-screen" aria-labelledby="mf-wt">
            {def.welcome.image && <img className="mf-hero" src={def.welcome.image} alt="" />}
            <h1 className="mf-title mf-big" id="mf-wt">
              {rc(def.welcome.title)}
            </h1>
            {def.welcome.message && <p className="mf-desc">{rc(def.welcome.message)}</p>}
            <p className="mf-hint">
              {t("takes", {
                n: p.minutes ?? Math.max(1, Math.round(allQuestions(def).length / 4)),
              })}
            </p>
            <button
              type="button"
              className="mf-btn mf-primary"
              autoFocus
              onClick={() => setStage("q")}
            >
              {def.welcome.buttonLabel || t("start")}
            </button>
            <span className="mf-hint mf-enter"> {t("pressEnter")}</span>
          </section>
        )}
        {stage === "q" && one && curId && (
          <section
            key={curId}
            ref={qbox}
            tabIndex={-1}
            className={`mf-screen mf-in-${dir}`}
            aria-label={`${idx + 1} ${t("of")} ${total}`}
          >
            {byId.get(curId)?.type === "group" ? (
              <>
                {byId.get(curId)!.title && (
                  <h2 className="mf-title mf-big">{rc(byId.get(curId)!.title)}</h2>
                )}
                {(byId.get(curId)!.children ?? [])
                  .filter((c) => wl.counted.includes(c.id))
                  .map((c) => renderQ(c, true))}
              </>
            ) : (
              renderQ(byId.get(curId)!)
            )}
            <div className="mf-actions">
              {(idx > 0 || (def.welcome.enabled && !p.resume)) && (
                <button type="button" className="mf-btn" onClick={back}>
                  {t("back")}
                </button>
              )}
              <button
                type="button"
                className="mf-btn mf-primary"
                disabled={sending}
                onClick={() => void next()}
              >
                {sending
                  ? t("sending")
                  : idx >= total - 1
                    ? t("submit")
                    : byId.get(curId)?.buttonLabel || t("ok")}
              </button>
              <span className="mf-hint mf-enter">{t("pressEnter")}</span>
              <span className="mf-hint mf-save" role="status" aria-live="polite">
                {saveState === "saving" ? t("saving") : saveState === "saved" ? t("saved") : ""}
              </span>
            </div>
            <input
              className="mf-hp"
              tabIndex={-1}
              autoComplete="off"
              aria-hidden="true"
              name="website"
              value={hp}
              onChange={(e) => setHp(e.target.value)}
            />
            {p.captcha && (
              <input
                className="mf-input mf-cap"
                aria-label="Verification code"
                placeholder="Verification"
                value={cap}
                onChange={(e) => setCap(e.target.value)}
              />
            )}
          </section>
        )}
        {stage === "q" && !one && (
          <form
            ref={qbox as never}
            className="mf-screen mf-list"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void submitAll();
            }}
          >
            <h1 className="mf-title mf-big">{rc(def.title)}</h1>
            {wl.path.map((id) => {
              const q = byId.get(id);
              if (!q) return null;
              if (q.type === "group")
                return (
                  <div key={id}>
                    {q.title && <h2 className="mf-title">{rc(q.title)}</h2>}
                    {(q.children ?? [])
                      .filter((c) => wl.counted.includes(c.id))
                      .map((c) => renderQ(c, true))}
                  </div>
                );
              return renderQ(q);
            })}
            {def.privacyNote && <p className="mf-hint">{def.privacyNote}</p>}
            <input
              className="mf-hp"
              tabIndex={-1}
              autoComplete="off"
              aria-hidden="true"
              name="website"
              value={hp}
              onChange={(e) => setHp(e.target.value)}
            />
            {p.captcha && (
              <input
                className="mf-input mf-cap"
                aria-label="Verification code"
                placeholder="Verification"
                value={cap}
                onChange={(e) => setCap(e.target.value)}
              />
            )}
            <div className="mf-actions">
              <button type="submit" className="mf-btn mf-primary" disabled={sending}>
                {sending ? t("sending") : t("submit")}
              </button>
              <span className="mf-hint mf-save" role="status" aria-live="polite">
                {saveState === "saving" ? t("saving") : saveState === "saved" ? t("saved") : ""}
              </span>
            </div>
          </form>
        )}
        {stage === "end" && (
          <section className="mf-screen mf-in-fwd" ref={qbox} tabIndex={-1} aria-labelledby="mf-et">
            <h1 className="mf-title mf-big" id="mf-et">
              {rc(ending.title)}
            </h1>
            {ending.message && <p className="mf-desc">{rc(ending.message)}</p>}
            {ending.showScore && score !== undefined && (
              <p className="mf-desc">Score: {Math.round(score * 10) / 10}</p>
            )}
            {ending.redirectUrl && /^https:\/\//i.test(ending.redirectUrl) && (
              <a className="mf-btn mf-primary" href={ending.redirectUrl} rel="noopener">
                {ending.buttonLabel || t("ok")}
              </a>
            )}
          </section>
        )}
      </main>
    </div>
  );
}

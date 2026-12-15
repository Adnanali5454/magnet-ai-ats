import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { PublicJob } from "@/server/careers/jobs";
import type { ConsentPurposeDef } from "@/lib/careers";
import { RETENTION_STATEMENT } from "@/lib/careers";

const CODES = [
  ["+91", "India +91"],
  ["+1", "US / Canada +1"],
  ["+44", "UK +44"],
  ["+971", "UAE +971"],
  ["+65", "Singapore +65"],
  ["+61", "Australia +61"],
  ["+49", "Germany +49"],
  ["+33", "France +33"],
  ["+966", "Saudi Arabia +966"],
  ["+974", "Qatar +974"],
  ["+92", "Pakistan +92"],
  ["+880", "Bangladesh +880"],
  ["+94", "Sri Lanka +94"],
  ["+977", "Nepal +977"],
  ["+60", "Malaysia +60"],
] as const;
const MAX_MB = 10;
const OK_EXT = /\.(pdf|docx?|odt|rtf|txt|png|jpe?g|heic)$/i;

type Errors = Record<string, string>;
export interface Attribution {
  src?: string;
  cmp?: string;
  tl?: string;
}

/** Remember where the visitor came from for the whole visit (the job page may be opened from the list, not the shared link). */
function useAttribution(a: Attribution): Attribution & { ref: string } {
  const [state, set] = useState<Attribution & { ref: string }>({ ...a, ref: "" });
  useEffect(() => {
    let saved: Attribution & { ref?: string } = {};
    try {
      saved = JSON.parse(sessionStorage.getItem("magnet_attr") ?? "{}");
    } catch {
      /* storage may be blocked */
    }
    const ext =
      document.referrer && new URL(document.referrer).host !== location.host
        ? document.referrer
        : "";
    const merged = {
      src: a.src ?? saved.src,
      cmp: a.cmp ?? saved.cmp,
      tl: a.tl ?? saved.tl,
      ref: saved.ref || ext,
    };
    if (a.src || a.tl)
      try {
        sessionStorage.setItem("magnet_attr", JSON.stringify(merged));
      } catch {
        /* ignore */
      }
    set(merged);
  }, [a.src, a.cmp, a.tl]);
  return state;
}

function xhrPost(
  url: string,
  body: FormData,
  onProgress?: (p: number) => void,
): Promise<{
  status: number;
  json: { error?: string; field?: string; fields?: Record<string, unknown>; reference?: string };
}> {
  return new Promise((resolve) => {
    const x = new XMLHttpRequest();
    x.open("POST", url);
    x.upload.onprogress = (e) =>
      e.lengthComputable && onProgress?.(Math.round((e.loaded / e.total) * 100));
    x.onload = () => {
      let json = {};
      try {
        json = JSON.parse(x.responseText);
      } catch {
        /* not JSON */
      }
      resolve({ status: x.status, json });
    };
    x.onerror = () =>
      resolve({
        status: 0,
        json: { error: "We could not reach the server. Check your connection and try again." },
      });
    x.send(body);
  });
}

function splitPhone(e164: string): { code: string; number: string } | null {
  const hit = [...CODES]
    .sort((a, b) => b[0].length - a[0].length)
    .find(([c]) => e164.startsWith(c));
  return hit ? { code: hit[0], number: e164.slice(hit[0].length) } : null;
}

export function ApplyForm({
  job,
  consents,
  attribution,
}: {
  job: PublicJob;
  consents: ConsentPurposeDef[];
  attribution: Attribution;
}) {
  const uid = useId();
  const navigate = useNavigate();
  const attr = useAttribution(attribution);
  const key = useMemo(
    () =>
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : String(Math.random()),
    [],
  );
  const [v, setV] = useState({
    fullName: "",
    email: "",
    code: "+91",
    phone: "",
    city: "",
    linkedin: "",
    links: "",
    coverNote: "",
    website: "",
  });
  const touched = useRef(new Set<string>());
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [ok, setOk] = useState<Record<string, boolean>>({
    processing: false,
    talent_pool: false,
    whatsapp: false,
  });
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [parse, setParse] = useState<{
    state: "idle" | "reading" | "done" | "failed";
    msg?: string;
  }>({ state: "idle" });
  const [progress, setProgress] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [general, setGeneral] = useState("");
  const summary = useRef<HTMLDivElement>(null);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => {
    touched.current.add(k);
    setV((s) => ({ ...s, [k]: e.target.value }));
  };

  const pickFile = async (f: File | null) => {
    setErrors((e) => ({ ...e, resume: "" }));
    setFile(null);
    setParse({ state: "idle" });
    if (!f) return;
    if (!OK_EXT.test(f.name))
      return setErrors((e) => ({
        ...e,
        resume: "Upload a PDF, Word document, picture or text file.",
      }));
    if (f.size > MAX_MB * 1048576)
      return setErrors((e) => ({
        ...e,
        resume: `The file is larger than ${MAX_MB} MB. Try a smaller copy.`,
      }));
    setFile(f);
    setParse({ state: "reading" });
    const fd = new FormData();
    fd.set("resume", f);
    const r = await xhrPost("/api/careers/parse", fd);
    if (r.status !== 200 || !r.json.fields)
      return setParse({
        state: "failed",
        msg: r.json.error ?? "We could not read the file. Please fill in the form by hand.",
      });
    const p = r.json.fields as Record<string, string | number>;
    setV((s) => {
      const n = { ...s };
      const fill = (k: keyof typeof s, val: unknown) => {
        if (val && !touched.current.has(k)) (n[k] as string) = String(val);
      };
      fill("fullName", p.fullName);
      fill("email", p.email);
      fill("city", p.city);
      if (typeof p.phone === "string" && !touched.current.has("phone")) {
        const sp = splitPhone(p.phone);
        if (sp) {
          n.code = sp.code;
          n.phone = sp.number;
        }
      }
      return n;
    });
    const found = Object.keys(p).length;
    setParse({
      state: "done",
      msg: found
        ? "We filled in what we could read from your resume. Please check it and fix anything that is wrong."
        : "We could not find details in this file. Please fill in the form.",
    });
  };

  const validate = (): Errors => {
    const e: Errors = {};
    if (v.fullName.trim().length < 2) e.fullName = "Enter your full name.";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.email.trim()))
      e.email = "Enter a valid email address, for example name@example.com.";
    const digits = v.phone.replace(/[\s()-]/g, "");
    if (!/^\d{6,12}$/.test(digits))
      e.phone = "Enter your phone number without the country code, digits only.";
    if (!file) e.resume = "Attach your resume (PDF or Word).";
    for (const q of job.questions)
      if (q.required && !answers[q.id]?.trim())
        e[`q:${q.id}`] = `Answer this question: ${q.question}`;
    if (!ok.processing)
      e.consent_processing = "Please tick the box that lets us consider your application.";
    return e;
  };

  const focusField = (k: string) => document.getElementById(`${uid}-${k}`)?.focus();
  const showErrors = (e: Errors) => {
    setErrors(e);
    const first = Object.keys(e).find((k) => e[k]);
    requestAnimationFrame(() => summary.current?.focus());
    return first;
  };

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setGeneral("");
    const e = validate();
    if (Object.keys(e).length) return void showErrors(e);
    setErrors({});
    setSending(true);
    setProgress(0);
    const fd = new FormData();
    fd.set("job", job.slug);
    fd.set("fullName", v.fullName.trim());
    fd.set("email", v.email.trim());
    fd.set("phone", `${v.code}${v.phone.replace(/[\s()-]/g, "")}`);
    fd.set("city", v.city);
    fd.set("linkedin", v.linkedin);
    fd.set("links", v.links);
    fd.set("coverNote", v.coverNote);
    fd.set("website", v.website);
    fd.set("key", key);
    fd.set(
      "answers",
      JSON.stringify(job.questions.map((q) => ({ id: q.id, answer: answers[q.id] ?? "" }))),
    );
    for (const c of consents) if (ok[c.purpose]) fd.set(`consent_${c.purpose}`, "on");
    for (const k of ["src", "cmp", "tl", "ref"] as const) if (attr[k]) fd.set(k, attr[k]!);
    if (file) fd.set("resume", file);
    const r = await xhrPost("/api/careers/apply", fd, setProgress);
    setSending(false);
    if (r.status === 201) {
      try {
        sessionStorage.removeItem("magnet_attr");
      } catch {
        /* ignore */
      }
      return void navigate({
        to: "/careers/applied",
        search: { job: job.slug, ref: r.json.reference ?? "" },
      });
    }
    setProgress(null);
    const msg = r.json.error ?? "Something went wrong. Please try again.";
    if (r.json.field) {
      const first = showErrors({ [r.json.field]: msg });
      if (first) setTimeout(() => focusField(first), 50);
    } else {
      setGeneral(msg);
      requestAnimationFrame(() => summary.current?.focus());
    }
  };

  const errKeys = Object.keys(errors).filter((k) => errors[k]);
  const field = (k: string) => ({
    id: `${uid}-${k}`,
    "aria-invalid": errors[k] ? (true as const) : undefined,
    "aria-describedby": errors[k] ? `${uid}-${k}-err` : undefined,
  });
  const Err = ({ k }: { k: string }) =>
    errors[k] ? (
      <p className="cs-err" id={`${uid}-${k}-err`}>
        {errors[k]}
      </p>
    ) : null;

  return (
    <form
      className="cs-form"
      onSubmit={submit}
      noValidate
      aria-labelledby={`${uid}-title`}
      encType="multipart/form-data"
    >
      <h2 id={`${uid}-title`}>Apply for this job</h2>
      <p className="cs-hint" style={{ marginTop: 0 }}>
        No account needed. It takes about two minutes.
      </p>

      {(errKeys.length > 0 || general) && (
        <div className="cs-errsum" role="alert" tabIndex={-1} ref={summary}>
          <h2>
            {general ? "We could not send your application" : "Please fix these before sending"}
          </h2>
          {general ? (
            <p>{general}</p>
          ) : (
            <ul>
              {errKeys.map((k) => (
                <li key={k}>
                  <a href={`#${uid}-${k}`} onClick={(e) => (e.preventDefault(), focusField(k))}>
                    {errors[k]}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div>
        <label className="cs-label" htmlFor={`${uid}-resume`}>
          Resume (PDF or Word, up to {MAX_MB} MB) <span aria-hidden="true">*</span>
        </label>
        <div className="cs-drop">
          <input
            {...field("resume")}
            type="file"
            accept=".pdf,.doc,.docx,.odt,.rtf,.txt,.png,.jpg,.jpeg,.heic"
            onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
            required
            aria-required="true"
          />
          <p className="cs-hint" aria-live="polite" style={{ marginBottom: 0 }}>
            {parse.state === "reading"
              ? "Reading your resume..."
              : parse.state === "idle" && file
                ? file.name
                : (parse.msg ?? "We will try to fill in your details from it.")}
          </p>
        </div>
        <Err k="resume" />
      </div>

      <div className="cs-row two">
        <div>
          <label className="cs-label" htmlFor={`${uid}-fullName`}>
            Full name <span aria-hidden="true">*</span>
          </label>
          <input
            {...field("fullName")}
            className="cs-input"
            value={v.fullName}
            onChange={set("fullName")}
            autoComplete="name"
            maxLength={120}
            required
            aria-required="true"
          />
          <Err k="fullName" />
        </div>
        <div>
          <label className="cs-label" htmlFor={`${uid}-email`}>
            Email <span aria-hidden="true">*</span>
          </label>
          <input
            {...field("email")}
            className="cs-input"
            type="email"
            inputMode="email"
            value={v.email}
            onChange={set("email")}
            autoComplete="email"
            maxLength={200}
            required
            aria-required="true"
          />
          <Err k="email" />
        </div>
      </div>
      <div className="cs-row two">
        <div>
          <label className="cs-label" htmlFor={`${uid}-phone`}>
            Phone, with country code <span aria-hidden="true">*</span>
          </label>
          <div className="cs-phone">
            <select
              aria-label="Country code"
              className="cs-select"
              value={v.code}
              onChange={set("code")}
            >
              {CODES.map(([c, n]) => (
                <option key={c} value={c}>
                  {n}
                </option>
              ))}
            </select>
            <input
              {...field("phone")}
              className="cs-input"
              type="tel"
              inputMode="tel"
              value={v.phone}
              onChange={set("phone")}
              autoComplete="tel-national"
              maxLength={20}
              required
              aria-required="true"
            />
          </div>
          <Err k="phone" />
        </div>
        <div>
          <label className="cs-label" htmlFor={`${uid}-city`}>
            City (optional)
          </label>
          <input
            {...field("city")}
            className="cs-input"
            value={v.city}
            onChange={set("city")}
            autoComplete="address-level2"
            maxLength={80}
          />
        </div>
      </div>

      {job.questions.length > 0 && (
        <fieldset className="cs-fieldset">
          <legend>A few questions</legend>
          <div className="cs-form">
            {job.questions.map((q) => (
              <div key={q.id}>
                {q.type === "yes_no" ? (
                  <div
                    role="radiogroup"
                    aria-labelledby={`${uid}-q-${q.id}-l`}
                    {...(errors[`q:${q.id}`] ? { "aria-describedby": `${uid}-q:${q.id}-err` } : {})}
                  >
                    <div className="cs-label" id={`${uid}-q-${q.id}-l`}>
                      {q.question}
                      {q.required && <span aria-hidden="true"> *</span>}
                    </div>
                    {["Yes", "No"].map((o) => (
                      <label
                        key={o}
                        style={{
                          marginRight: "1.25rem",
                          display: "inline-flex",
                          gap: "0.4rem",
                          alignItems: "center",
                          minHeight: 44,
                        }}
                      >
                        <input
                          type="radio"
                          name={`${uid}-q-${q.id}`}
                          id={o === "Yes" ? `${uid}-q:${q.id}` : undefined}
                          checked={answers[q.id] === o}
                          onChange={() => setAnswers((a) => ({ ...a, [q.id]: o }))}
                        />{" "}
                        {o}
                      </label>
                    ))}
                  </div>
                ) : q.type === "choice" ? (
                  <>
                    <label className="cs-label" htmlFor={`${uid}-q:${q.id}`}>
                      {q.question}
                      {q.required && <span aria-hidden="true"> *</span>}
                    </label>
                    <select
                      {...field(`q:${q.id}`)}
                      className="cs-select"
                      value={answers[q.id] ?? ""}
                      onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))}
                    >
                      <option value="">Choose one</option>
                      {q.options.map((o) => (
                        <option key={o} value={o}>
                          {o}
                        </option>
                      ))}
                    </select>
                  </>
                ) : (
                  <>
                    <label className="cs-label" htmlFor={`${uid}-q:${q.id}`}>
                      {q.question}
                      {q.required && <span aria-hidden="true"> *</span>}
                    </label>
                    <textarea
                      {...field(`q:${q.id}`)}
                      className="cs-textarea"
                      style={{ minHeight: "5rem" }}
                      maxLength={2000}
                      value={answers[q.id] ?? ""}
                      onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))}
                    />
                  </>
                )}
                <Err k={`q:${q.id}`} />
              </div>
            ))}
          </div>
        </fieldset>
      )}

      <div className="cs-row two">
        <div>
          <label className="cs-label" htmlFor={`${uid}-linkedin`}>
            LinkedIn profile (optional)
          </label>
          <input
            {...field("linkedin")}
            className="cs-input"
            type="url"
            inputMode="url"
            value={v.linkedin}
            onChange={set("linkedin")}
            placeholder="https://"
            maxLength={300}
          />
        </div>
        <div>
          <label className="cs-label" htmlFor={`${uid}-links`}>
            Portfolio or other links (optional)
          </label>
          <input
            {...field("links")}
            className="cs-input"
            value={v.links}
            onChange={set("links")}
            placeholder="https://"
            maxLength={600}
          />
        </div>
      </div>
      <div>
        <label className="cs-label" htmlFor={`${uid}-coverNote`}>
          A short note for the team (optional)
        </label>
        <textarea
          {...field("coverNote")}
          className="cs-textarea"
          value={v.coverNote}
          onChange={set("coverNote")}
          maxLength={4000}
        />
      </div>

      {/* robots fill every field; people never see or reach this one */}
      <div className="cs-hp" aria-hidden="true">
        <label>
          Website
          <input
            type="text"
            name="website"
            tabIndex={-1}
            autoComplete="off"
            value={v.website}
            onChange={set("website")}
          />
        </label>
      </div>

      <fieldset className="cs-fieldset">
        <legend>Your consent</legend>
        <div className="cs-form">
          {consents.map((c) => (
            <div key={c.purpose}>
              <div className="cs-check">
                <input
                  type="checkbox"
                  {...field(`consent_${c.purpose}`)}
                  checked={ok[c.purpose]}
                  onChange={(e) => setOk((s) => ({ ...s, [c.purpose]: e.target.checked }))}
                  aria-required={c.required || undefined}
                />
                <label htmlFor={`${uid}-consent_${c.purpose}`}>
                  {c.label}
                  {c.required ? (
                    <span aria-hidden="true"> *</span>
                  ) : (
                    <span className="cs-hint"> (optional)</span>
                  )}
                </label>
              </div>
              <details style={{ marginLeft: "2.1rem" }}>
                <summary className="cs-hint" style={{ cursor: "pointer", minHeight: 32 }}>
                  Read the full wording
                </summary>
                <p className="cs-hint">{c.body}</p>
              </details>
              <Err k={`consent_${c.purpose}`} />
            </div>
          ))}
          <p className="cs-note" style={{ margin: 0 }}>
            {RETENTION_STATEMENT}
          </p>
        </div>
      </fieldset>

      {progress !== null && sending && (
        <div>
          <div
            className="cs-progress"
            role="progressbar"
            aria-label="Sending your application"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress}
          >
            <span style={{ width: `${progress}%` }} />
          </div>
          <p className="cs-hint" aria-live="polite">
            {progress < 100 ? `Sending... ${progress}%` : "Almost done..."}
          </p>
        </div>
      )}
      <div>
        <button className="cs-btn" type="submit" disabled={sending}>
          {sending ? "Sending..." : "Send my application"}
        </button>
      </div>
    </form>
  );
}

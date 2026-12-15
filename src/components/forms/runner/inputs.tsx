import { useCallback, useEffect, useRef, useState } from "react";
import type { Question } from "@/lib/forms/types";
import type { FileRef } from "@/lib/forms/types";
import type { UiKey } from "@/lib/forms/i18n";
import type { RunnerClient } from "./client";

export type T = (k: UiKey, v?: Record<string, string | number>) => string;
export interface InputProps {
  q: Question;
  value: unknown;
  onChange(v: unknown): void;
  /** choice questions advance on their own after a pick */
  onPick?(): void;
  t: T;
  id: string;
  invalid: boolean;
  describedBy?: string;
  client: RunnerClient;
  ensureToken(): Promise<string>;
  linkedinImport: boolean;
  preview: boolean;
}

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
export const optionsOf = (q: Question) =>
  q.options && q.options.length
    ? q.options
    : q.type === "yes_no"
      ? [
          { id: "yes", label: "Yes" },
          { id: "no", label: "No" },
        ]
      : [];

// ---- text like ------------------------------------------------------------------------------------------------------------------
export function TextInput({ q, value, onChange, t, id, invalid, describedBy }: InputProps) {
  const common = {
    id,
    "aria-invalid": invalid || undefined,
    "aria-describedby": describedBy,
    "aria-required": q.required || undefined,
    className: "mf-input",
    placeholder:
      q.placeholder ??
      (q.type === "long_text" || q.type === "short_text" ? t("typeHere") : undefined),
  } as const;
  const v = typeof value === "string" || typeof value === "number" ? String(value) : "";
  if (q.type === "long_text")
    return (
      <textarea
        {...common}
        rows={5}
        maxLength={q.maxLength ?? 5000}
        value={v}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  const type =
    q.type === "email"
      ? "email"
      : q.type === "number"
        ? "number"
        : q.type === "date"
          ? "date"
          : q.type === "website"
            ? "url"
            : "text";
  return (
    <input
      {...common}
      type={type}
      inputMode={q.type === "number" ? "decimal" : q.type === "email" ? "email" : undefined}
      autoComplete={q.type === "email" ? "email" : undefined}
      min={q.type === "number" ? q.min : undefined}
      max={q.type === "number" ? q.max : undefined}
      maxLength={q.type === "short_text" ? (q.maxLength ?? 500) : undefined}
      value={v}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

const DIAL: [string, string][] = [
  ["IN", "+91"],
  ["US", "+1"],
  ["GB", "+44"],
  ["AE", "+971"],
  ["SG", "+65"],
  ["AU", "+61"],
  ["CA", "+1"],
  ["DE", "+49"],
  ["FR", "+33"],
  ["NP", "+977"],
  ["BD", "+880"],
  ["LK", "+94"],
  ["SA", "+966"],
  ["QA", "+974"],
  ["ZA", "+27"],
];
export function splitPhone(v: unknown): { dial: string; rest: string } {
  const s = typeof v === "string" ? v : "";
  const hit = [...DIAL].sort((a, b) => b[1].length - a[1].length).find(([, d]) => s.startsWith(d));
  return hit
    ? { dial: hit[1], rest: s.slice(hit[1].length) }
    : { dial: "+91", rest: s.replace(/^\+/, "") };
}
export function PhoneInput({ value, onChange, id, invalid, describedBy, q }: InputProps) {
  const { dial, rest } = splitPhone(value);
  const set = (d: string, r: string) => onChange(r ? `${d}${r.replace(/\D/g, "")}` : "");
  return (
    <div className="mf-phone">
      <select
        aria-label="Country code"
        className="mf-input mf-dial"
        value={dial}
        onChange={(e) => set(e.target.value, rest)}
      >
        {DIAL.map(([c, d]) => (
          <option key={c} value={d}>{`${c} ${d}`}</option>
        ))}
      </select>
      <input
        id={id}
        className="mf-input"
        type="tel"
        inputMode="tel"
        autoComplete="tel-national"
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        aria-required={q.required || undefined}
        value={rest}
        onChange={(e) => set(dial, e.target.value)}
      />
    </div>
  );
}

// ---- choices --------------------------------------------------------------------------------------------------------------------
export function ChoiceInput({ q, value, onChange, onPick, t, id, describedBy }: InputProps) {
  const opts = optionsOf(q);
  const multi = (q.maxChoices ?? 1) > 1 && q.type !== "yes_no" && q.type !== "dropdown";
  const picked = Array.isArray(value)
    ? (value as string[])
    : value === undefined || value === "" || value === null
      ? []
      : [typeof value === "boolean" ? (value ? "yes" : "no") : String(value)];
  const other = picked.find((p) => p.startsWith("other:"));
  const [otherText, setOtherText] = useState(other ? other.slice(6) : "");
  const order = useRef<string[] | null>(null);
  if (!order.current) {
    const ids = opts.map((o) => o.id);
    if (q.randomize)
      for (let i = ids.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [ids[i], ids[j]] = [ids[j], ids[i]];
      }
    order.current = ids;
  }
  const ordered = order.current.map((i) => opts.find((o) => o.id === i)!).filter(Boolean);
  if (q.type === "dropdown")
    return (
      <select
        id={id}
        className="mf-input"
        aria-describedby={describedBy}
        aria-required={q.required || undefined}
        value={picked[0] ?? ""}
        onChange={(e) => onChange(e.target.value || undefined)}
      >
        <option value="">{t("choose")}</option>
        {opts.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    );
  const toggle = (oid: string) => {
    if (multi) {
      const next = picked.includes(oid)
        ? picked.filter((x) => x !== oid)
        : [...picked, oid].slice(-(q.maxChoices ?? 1));
      onChange(next);
    } else {
      onChange(q.type === "yes_no" ? oid === "yes" : oid);
      onPick?.();
    }
  };
  return (
    <div
      id={id}
      role={multi ? "group" : "radiogroup"}
      aria-describedby={describedBy}
      className={q.type === "picture_choice" ? "mf-choices mf-pics" : "mf-choices"}
    >
      {ordered.map((o, n) => {
        const on = picked.includes(o.id);
        return (
          <button
            key={o.id}
            type="button"
            role={multi ? "checkbox" : "radio"}
            aria-checked={on}
            className={`mf-choice${on ? " is-on" : ""}`}
            onClick={() => toggle(o.id)}
          >
            {q.type === "picture_choice" && o.image && (
              <img src={o.image} alt="" loading="lazy" className="mf-pic" />
            )}
            <span className="mf-key" aria-hidden="true">
              {q.type === "yes_no" ? (o.id === "yes" ? "Y" : "N") : LETTERS[n]}
            </span>
            <span className="mf-choice-label">
              {q.type === "yes_no" ? t(o.id === "yes" ? "yes" : "no") : o.label}
            </span>
          </button>
        );
      })}
      {q.allowOther && (
        <div className={`mf-choice mf-other${other !== undefined ? " is-on" : ""}`}>
          <span className="mf-key" aria-hidden="true">
            +
          </span>
          <input
            aria-label={t("otherOption")}
            className="mf-other-input"
            placeholder={t("otherOption")}
            value={otherText}
            maxLength={200}
            onChange={(e) => {
              setOtherText(e.target.value);
              const rest = picked.filter((p) => !p.startsWith("other:"));
              onChange(
                e.target.value.trim()
                  ? multi
                    ? [...rest, `other:${e.target.value.trim()}`]
                    : `other:${e.target.value.trim()}`
                  : multi
                    ? rest
                    : undefined,
              );
            }}
          />
        </div>
      )}
    </div>
  );
}

// ---- scales ---------------------------------------------------------------------------------------------------------------------
export function ScaleInput({ q, value, onChange, onPick, id, describedBy }: InputProps) {
  const nps = q.type === "nps";
  const rating = q.type === "rating";
  const steps = nps ? 11 : (q.steps ?? 5);
  const lo = nps ? 0 : rating || q.startAtOne !== false ? 1 : 0;
  const items = Array.from({ length: nps ? 11 : steps }, (_, i) => lo + i);
  const cur = typeof value === "number" ? value : undefined;
  return (
    <div
      id={id}
      role="radiogroup"
      aria-describedby={describedBy}
      className={`mf-scale${rating ? " mf-stars" : ""}`}
    >
      {items.map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={cur === n}
          aria-label={rating ? `${n} of ${steps}` : String(n)}
          className={`mf-step${cur === n ? " is-on" : ""}${rating && cur !== undefined && n <= cur ? " is-lit" : ""}`}
          onClick={() => {
            onChange(n);
            onPick?.();
          }}
        >
          {rating ? "★" : n}
        </button>
      ))}
      {(q.labels?.left || q.labels?.right) && (
        <div className="mf-scale-labels" aria-hidden="true">
          <span>{q.labels?.left}</span>
          <span>{q.labels?.center}</span>
          <span>{q.labels?.right}</span>
        </div>
      )}
    </div>
  );
}

export function RankingInput({ q, value, onChange, t, id, describedBy }: InputProps) {
  const opts = optionsOf(q);
  const cur =
    Array.isArray(value) && (value as string[]).length === opts.length
      ? (value as string[])
      : opts.map((o) => o.id);
  useEffect(() => {
    if (!Array.isArray(value)) onChange(cur);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const move = (i: number, d: number) => {
    const next = [...cur];
    const j = i + d;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };
  return (
    <div id={id} aria-describedby={describedBy}>
      <p className="mf-hint">{t("rankHint")}</p>
      <ol className="mf-rank">
        {cur.map((oid, i) => (
          <li key={oid} className="mf-rank-item">
            <span className="mf-key" aria-hidden="true">
              {i + 1}
            </span>
            <span className="mf-choice-label">{opts.find((o) => o.id === oid)?.label}</span>
            <button
              type="button"
              className="mf-icon"
              aria-label={`Move ${opts.find((o) => o.id === oid)?.label} up`}
              disabled={i === 0}
              onClick={() => move(i, -1)}
            >
              ↑
            </button>
            <button
              type="button"
              className="mf-icon"
              aria-label={`Move ${opts.find((o) => o.id === oid)?.label} down`}
              disabled={i === cur.length - 1}
              onClick={() => move(i, 1)}
            >
              ↓
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function MatrixInput({ q, value, onChange, id, describedBy }: InputProps) {
  const v = (value && typeof value === "object" ? value : {}) as Record<string, string | string[]>;
  const set = (r: string, c: string) => {
    if (q.multiple) {
      const cur = Array.isArray(v[r]) ? (v[r] as string[]) : [];
      onChange({ ...v, [r]: cur.includes(c) ? cur.filter((x) => x !== c) : [...cur, c] });
    } else onChange({ ...v, [r]: c });
  };
  return (
    <div className="mf-matrix-wrap" id={id} aria-describedby={describedBy}>
      <table className="mf-matrix">
        <thead>
          <tr>
            <td />
            {(q.columns ?? []).map((c) => (
              <th key={c.id} scope="col">
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(q.rows ?? []).map((r) => (
            <tr key={r.id}>
              <th scope="row">{r.label}</th>
              {(q.columns ?? []).map((c) => {
                const on = q.multiple
                  ? ((v[r.id] as string[]) ?? []).includes(c.id)
                  : v[r.id] === c.id;
                return (
                  <td key={c.id}>
                    <input
                      type={q.multiple ? "checkbox" : "radio"}
                      name={`${id}-${r.id}`}
                      checked={on}
                      aria-label={`${r.label}: ${c.label}`}
                      onChange={() => set(r.id, c.id)}
                    />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---- legal, contact, address, linkedin -------------------------------------------------------------------------------------------
export function LegalInput({ q, value, onChange, id, describedBy }: InputProps) {
  return (
    <label className="mf-legal">
      <input
        id={id}
        type="checkbox"
        checked={value === true}
        aria-describedby={describedBy}
        aria-required={q.required || undefined}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>{q.consent?.text ?? q.title}</span>
    </label>
  );
}

const PART_LABEL: Record<string, string> = {
  first_name: "First name",
  last_name: "Last name",
  email: "Email",
  phone: "Phone with country code",
  company: "Company",
  name: "Name",
};
export function ContactInput(props: InputProps) {
  const { q, value, onChange, id, describedBy } = props;
  const v = (value && typeof value === "object" ? value : {}) as Record<string, string>;
  const parts = q.parts ?? ["first_name", "last_name", "email", "phone"];
  return (
    <div className="mf-grid" id={id} role="group" aria-describedby={describedBy}>
      {parts.map((p, n) => (
        <label key={p} className="mf-field">
          <span className="mf-label-sm">{PART_LABEL[p] ?? p}</span>
          {p === "phone" ? (
            <PhoneInput
              {...props}
              q={{ ...q, required: false }}
              value={v[p]}
              onChange={(x) => onChange({ ...v, [p]: x })}
              id={`${id}-${p}`}
              invalid={false}
              describedBy={undefined}
            />
          ) : (
            <input
              id={n === 0 ? `${id}-first` : undefined}
              className="mf-input"
              type={p === "email" ? "email" : "text"}
              autoComplete={
                p === "email"
                  ? "email"
                  : p === "first_name"
                    ? "given-name"
                    : p === "last_name"
                      ? "family-name"
                      : undefined
              }
              maxLength={120}
              value={v[p] ?? ""}
              onChange={(e) => onChange({ ...v, [p]: e.target.value })}
            />
          )}
        </label>
      ))}
    </div>
  );
}
export function AddressInput({ value, onChange, id, describedBy }: InputProps) {
  const v = (value && typeof value === "object" ? value : {}) as Record<string, string>;
  const f = (k: string, label: string, auto: string, wide = false) => (
    <label key={k} className={`mf-field${wide ? " mf-wide" : ""}`}>
      <span className="mf-label-sm">{label}</span>
      <input
        id={k === "line1" ? `${id}-first` : undefined}
        className="mf-input"
        autoComplete={auto}
        maxLength={160}
        value={v[k] ?? ""}
        onChange={(e) => onChange({ ...v, [k]: e.target.value })}
      />
    </label>
  );
  return (
    <div className="mf-grid" id={id} role="group" aria-describedby={describedBy}>
      {f("line1", "Address line 1", "address-line1", true)}
      {f("line2", "Address line 2", "address-line2", true)}
      {f("city", "City", "address-level2")}
      {f("state", "State", "address-level1")}
      {f("postal", "PIN or postal code", "postal-code")}
      {f("country", "Country", "country-name")}
    </div>
  );
}
export function LinkedinInput({
  q,
  value,
  onChange,
  t,
  id,
  invalid,
  describedBy,
  linkedinImport,
}: InputProps) {
  const url =
    value && typeof value === "object"
      ? ((value as { url?: string }).url ?? "")
      : typeof value === "string"
        ? value
        : "";
  return (
    <div>
      <input
        id={id}
        className="mf-input"
        type="url"
        placeholder="https://www.linkedin.com/in/your-name"
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        aria-required={q.required || undefined}
        value={url}
        onChange={(e) => onChange(e.target.value ? { url: e.target.value } : undefined)}
      />
      <p className="mf-hint">
        {t("linkedin")}
        {linkedinImport ? "" : ""}
      </p>
    </div>
  );
}

// ---- files, recording, signature ---------------------------------------------------------------------------------------------------
function useUpload(props: InputProps) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = useCallback(
    async (blob: Blob, name: string): Promise<FileRef | null> => {
      setBusy(true);
      setErr(null);
      try {
        const token = await props.ensureToken();
        return await props.client.upload(token, props.q.id, blob, name);
      } catch (e) {
        setErr(e instanceof Error ? e.message : "The upload failed. Please try again.");
        return null;
      } finally {
        setBusy(false);
      }
    },
    [props],
  );
  return { busy, err, run };
}

export function FileInput(props: InputProps) {
  const { q, value, onChange, t, id, describedBy } = props;
  const files = Array.isArray(value) ? (value as FileRef[]) : [];
  const { busy, err, run } = useUpload(props);
  const max = q.maxFiles ?? 1;
  const accept =
    q.type === "video_answer"
      ? "video/*"
      : q.type === "audio_answer"
        ? "audio/*"
        : (q.accept ?? [])
            .map((a) => (a === "image" ? "image/*" : `.${a.replace(/^\./, "")}`))
            .join(",") || undefined;
  const add = async (list: FileList | null) => {
    if (!list) return;
    let cur = [...files];
    for (const f of Array.from(list)) {
      if (cur.length >= max) break;
      const ref = await run(f, f.name);
      if (ref) cur = [...cur, ref];
    }
    onChange(cur.length ? cur : undefined);
  };
  return (
    <div>
      <label className="mf-drop">
        <input
          id={id}
          type="file"
          className="mf-file"
          accept={accept}
          multiple={max > 1}
          aria-describedby={describedBy}
          onChange={(e) => {
            void add(e.target.files);
            e.target.value = "";
          }}
          disabled={busy || files.length >= max}
        />
        <span>{busy ? t("sending") : files.length >= max ? "" : t("dropFile")}</span>
      </label>
      {files.length > 0 && (
        <ul className="mf-files">
          {files.map((f) => (
            <li key={f.id}>
              <span>{f.name}</span>
              <button
                type="button"
                className="mf-link"
                onClick={() => {
                  const next = files.filter((x) => x.id !== f.id);
                  onChange(next.length ? next : undefined);
                }}
              >
                {t("clear")}
              </button>
            </li>
          ))}
        </ul>
      )}
      {err && (
        <p className="mf-error" role="alert">
          {err}
        </p>
      )}
    </div>
  );
}

export function RecordInput(props: InputProps) {
  const { q, value, onChange, t, id, describedBy } = props;
  const video = q.type === "video_answer";
  const files = Array.isArray(value) ? (value as FileRef[]) : [];
  const { busy, err, run } = useUpload(props);
  const [rec, setRec] = useState<"idle" | "recording">("idle");
  const [secs, setSecs] = useState(0);
  const [support] = useState(
    () =>
      typeof window !== "undefined" &&
      !!navigator.mediaDevices?.getUserMedia &&
      typeof MediaRecorder !== "undefined",
  );
  const mr = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const preview = useRef<HTMLVideoElement>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const chunks = useRef<Blob[]>([]);
  const limit = q.maxSeconds ?? 60;
  const stopAll = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    stream.current?.getTracks().forEach((x) => x.stop());
    stream.current = null;
  }, []);
  useEffect(() => stopAll, [stopAll]);
  const start = async () => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: video ? { facingMode: "user", width: 640 } : false,
      });
      stream.current = s;
      if (video && preview.current) {
        preview.current.srcObject = s;
        void preview.current.play();
      }
      const type = [
        "video/webm;codecs=vp8,opus",
        "video/webm",
        "audio/webm",
        "audio/ogg",
        "video/mp4",
      ].find((x) => MediaRecorder.isTypeSupported?.(x) && (video ? x.startsWith("video") : true));
      const r = new MediaRecorder(
        s,
        type
          ? { mimeType: type, videoBitsPerSecond: 600_000, audioBitsPerSecond: 64_000 }
          : undefined,
      );
      chunks.current = [];
      r.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      r.onstop = async () => {
        stopAll();
        setRec("idle");
        const blob = new Blob(chunks.current, {
          type: r.mimeType || (video ? "video/webm" : "audio/webm"),
        });
        const ref = await run(
          blob,
          `${video ? "video" : "audio"}-answer.${blob.type.includes("mp4") ? "mp4" : blob.type.includes("ogg") ? "ogg" : "webm"}`,
        );
        if (ref) onChange([ref]);
      };
      mr.current = r;
      r.start(1000);
      setSecs(0);
      setRec("recording");
      timer.current = setInterval(
        () =>
          setSecs((x) => {
            if (x + 1 >= limit) mr.current?.stop();
            return x + 1;
          }),
        1000,
      );
    } catch {
      setRec("idle");
    }
  };
  if (!support) return <FileInput {...props} />;
  return (
    <div id={id} role="group" aria-describedby={describedBy}>
      {video && (
        <video
          ref={preview}
          className="mf-video"
          muted
          playsInline
          aria-label="Camera preview"
          hidden={rec !== "recording"}
        />
      )}
      <div className="mf-row">
        {rec === "idle" ? (
          <button type="button" className="mf-btn" onClick={start} disabled={busy}>
            {files.length ? t("retake") : t("record")}
          </button>
        ) : (
          <button type="button" className="mf-btn" onClick={() => mr.current?.stop()}>
            {t("stop")}
          </button>
        )}
        <span className="mf-hint" role="status">
          {rec === "recording"
            ? `${secs}s / ${limit}s`
            : busy
              ? t("sending")
              : files.length
                ? t("saved")
                : `${limit}s max`}
        </span>
      </div>
      {err && (
        <p className="mf-error" role="alert">
          {err}
        </p>
      )}
    </div>
  );
}

export function SignatureInput(props: InputProps) {
  const { value, onChange, t, id, describedBy } = props;
  const cur =
    value && typeof value === "object" ? (value as { fileId: string; typed?: string }) : null;
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const dirty = useRef(false);
  const [typed, setTyped] = useState(cur?.typed ?? "");
  const { busy, err, run } = useUpload(props);
  const ctx = () => canvas.current!.getContext("2d")!;
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    c.width = 600;
    c.height = 200;
    const g = c.getContext("2d")!;
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, 600, 200);
    g.lineWidth = 3;
    g.lineCap = "round";
    g.strokeStyle = "#111111";
  }, []);
  const pos = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return [
      ((e.clientX - r.left) / r.width) * 600,
      ((e.clientY - r.top) / r.height) * 200,
    ] as const;
  };
  const commit = async (name: string) => {
    const blob = await new Promise<Blob | null>((res) => canvas.current!.toBlob(res, "image/png"));
    if (!blob) return;
    const ref = await run(blob, "signature.png");
    if (ref) onChange({ fileId: ref.id, typed: name || undefined });
  };
  const clear = () => {
    const g = ctx();
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, 600, 200);
    dirty.current = false;
    onChange(undefined);
  };
  const stamp = async () => {
    if (!typed.trim()) return;
    const g = ctx();
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, 600, 200);
    g.fillStyle = "#111111";
    g.font = 'italic 56px Georgia, "Times New Roman", serif';
    g.fillText(typed.trim().slice(0, 40), 24, 120);
    await commit(typed.trim());
  };
  return (
    <div id={id} role="group" aria-describedby={describedBy}>
      <canvas
        ref={canvas}
        className="mf-sign"
        aria-label={t("signHere")}
        onPointerDown={(e) => {
          drawing.current = true;
          canvas.current!.setPointerCapture(e.pointerId);
          const [x, y] = pos(e);
          const g = ctx();
          g.beginPath();
          g.moveTo(x, y);
        }}
        onPointerMove={(e) => {
          if (!drawing.current) return;
          const [x, y] = pos(e);
          const g = ctx();
          g.lineTo(x, y);
          g.stroke();
          dirty.current = true;
        }}
        onPointerUp={() => {
          if (!drawing.current) return;
          drawing.current = false;
          if (dirty.current) void commit(typed.trim());
        }}
        style={{ touchAction: "none" }}
      />
      <div className="mf-row">
        <button type="button" className="mf-link" onClick={clear}>
          {t("clear")}
        </button>
        {busy && (
          <span className="mf-hint" role="status">
            {t("sending")}
          </span>
        )}
        {cur && !busy && (
          <span className="mf-hint" role="status">
            {t("saved")}
          </span>
        )}
      </div>
      <label className="mf-field">
        <span className="mf-label-sm">{t("typedName")}</span>
        <input
          className="mf-input"
          value={typed}
          maxLength={80}
          onChange={(e) => setTyped(e.target.value)}
          onBlur={() => {
            if (typed.trim() && !dirty.current) void stamp();
          }}
        />
      </label>
      {err && (
        <p className="mf-error" role="alert">
          {err}
        </p>
      )}
    </div>
  );
}

export function BookingInput({ q, value, onChange, t, id, describedBy, client }: InputProps) {
  const [slots, setSlots] = useState<{ starts_at: string }[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    client.slots(q.id).then(
      (s) => live && setSlots(s),
      (e) => live && setErr(e instanceof Error ? e.message : t("error")),
    );
    return () => {
      live = false;
    };
  }, [client, q.id, t]);
  const cur = value && typeof value === "object" ? (value as { startsAt: string }).startsAt : "";
  if (err)
    return (
      <p className="mf-error" role="alert">
        {err}
      </p>
    );
  if (!slots)
    return (
      <p className="mf-hint" role="status">
        {t("sending")}
      </p>
    );
  if (!slots.length) return <p className="mf-hint">{t("noTimes")}</p>;
  const days = new Map<string, string[]>();
  for (const s of slots) {
    const d = new Date(s.starts_at).toLocaleDateString(undefined, {
      weekday: "short",
      day: "numeric",
      month: "short",
    });
    days.set(d, [...(days.get(d) ?? []), s.starts_at]);
  }
  return (
    <div id={id} role="radiogroup" aria-describedby={describedBy} aria-label={t("chooseTime")}>
      {[...days.entries()].slice(0, 10).map(([day, list]) => (
        <div key={day} className="mf-day">
          <strong className="mf-day-name">{day}</strong>
          <div className="mf-times">
            {list.slice(0, 12).map((iso) => (
              <button
                key={iso}
                type="button"
                role="radio"
                aria-checked={cur === iso}
                className={`mf-step mf-time${cur === iso ? " is-on" : ""}`}
                onClick={() => onChange({ startsAt: iso })}
              >
                {new Date(iso).toLocaleTimeString(undefined, {
                  hour: "numeric",
                  minute: "2-digit",
                })}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function renderInput(p: InputProps) {
  switch (p.q.type) {
    case "short_text":
    case "long_text":
    case "email":
    case "number":
    case "website":
    case "date":
      return <TextInput {...p} />;
    case "phone":
      return <PhoneInput {...p} />;
    case "multiple_choice":
    case "picture_choice":
    case "dropdown":
    case "yes_no":
      return <ChoiceInput {...p} />;
    case "opinion_scale":
    case "rating":
    case "nps":
      return <ScaleInput {...p} />;
    case "ranking":
      return <RankingInput {...p} />;
    case "matrix":
      return <MatrixInput {...p} />;
    case "file_upload":
      return <FileInput {...p} />;
    case "video_answer":
    case "audio_answer":
      return <RecordInput {...p} />;
    case "signature":
      return <SignatureInput {...p} />;
    case "legal":
      return <LegalInput {...p} />;
    case "contact":
      return <ContactInput {...p} />;
    case "address":
      return <AddressInput {...p} />;
    case "booking":
      return <BookingInput {...p} />;
    case "linkedin_import":
      return <LinkedinInput {...p} />;
    default:
      return null;
  }
}

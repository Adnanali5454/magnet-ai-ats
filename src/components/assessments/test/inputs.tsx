/* eslint-disable @typescript-eslint/no-explicit-any */
/** Answer inputs of the candidate test page, one per question type. Plain controls, labelled, keyboard friendly. */
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { typingMetrics } from "@/lib/assessments";
import { tapi, type TestQuestion } from "./api";

export interface InputProps {
  q: TestQuestion;
  value: Record<string, any>;
  onChange(next: Record<string, any>): void;
  disabled: boolean;
  token: string;
  /** reports a paste so the integrity log can see it (length only, never the text) */
  onPaste?(chars: number): void;
}

const area =
  "w-full rounded-lg border border-input bg-card p-3 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";

export function ChoiceInput({ q, value, onChange, disabled }: InputProps) {
  const multiple = q.type === "mcq_multiple";
  const picked: string[] = value.selected ?? [];
  const opts = (q.content.options ?? []) as { id: string; text: string }[];
  const toggle = (id: string) =>
    onChange({
      selected: multiple
        ? picked.includes(id)
          ? picked.filter((x) => x !== id)
          : [...picked, id]
        : [id],
    });
  return (
    <fieldset className="space-y-2" disabled={disabled}>
      <legend className="sr-only">
        {multiple ? "Choose all that apply" : "Choose one answer"}
      </legend>
      {multiple && <p className="text-sm text-muted-foreground">Choose all that apply.</p>}
      {opts.map((o) => (
        <label
          key={o.id}
          className="flex min-h-12 cursor-pointer items-start gap-3 rounded-lg border border-input bg-card p-3 text-base has-[:checked]:border-primary has-[:checked]:bg-accent"
        >
          <input
            type={multiple ? "checkbox" : "radio"}
            name={`q-${q.id}`}
            checked={picked.includes(o.id)}
            onChange={() => toggle(o.id)}
            className="mt-1 size-5 shrink-0"
          />
          <span>{o.text}</span>
        </label>
      ))}
      {!multiple && picked.length > 0 && !disabled && (
        <button
          type="button"
          className="text-sm underline"
          onClick={() => onChange({ selected: [] })}
        >
          Clear my answer
        </button>
      )}
    </fieldset>
  );
}

export function TextInput({ q, value, onChange, disabled, onPaste }: InputProps) {
  const long = q.type !== "short_answer";
  const max = long
    ? ((q.content.max_words ?? 400) as number)
    : ((q.content.max_chars ?? 500) as number);
  const text: string = value.text ?? "";
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  return (
    <div>
      <label className="sr-only" htmlFor={`a-${q.id}`}>
        Your answer
      </label>
      <textarea
        id={`a-${q.id}`}
        className={area}
        rows={long ? 12 : 4}
        value={text}
        disabled={disabled}
        maxLength={long ? max * 12 : max}
        onPaste={(e) => onPaste?.(e.clipboardData.getData("text").length)}
        onChange={(e) => onChange({ ...value, text: e.target.value })}
        aria-describedby={`c-${q.id}`}
      />
      <p id={`c-${q.id}`} className="mt-1 text-xs text-muted-foreground">
        {long ? `${words} of about ${max} words` : `${text.length} of ${max} characters`}
      </p>
    </div>
  );
}

export function TakeHomeInput(p: InputProps) {
  const { q, value, onChange, disabled } = p;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const files: { id: string; name: string; size: number }[] = value.files ?? [];
  async function upload(f: File) {
    setBusy(true);
    setErr("");
    try {
      const form = new FormData();
      form.set("file", f);
      await tapi(p.token, `/files/${q.id}`, { form });
      const st = await tapi<any>(p.token, "/state");
      const fresh = st.sections.flatMap((s: any) => s.questions).find((x: any) => x.id === q.id);
      if (fresh) onChange({ ...value, ...fresh.answer, text: value.text ?? "" });
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }
  const deliverable = q.content.deliverable ?? "both";
  return (
    <div className="space-y-4">
      <TextInput {...p} />
      {deliverable !== "file" && (
        <div>
          <label htmlFor={`u-${q.id}`} className="mb-1 block text-sm font-semibold">
            Link to your work (https)
          </label>
          <input
            id={`u-${q.id}`}
            type="url"
            inputMode="url"
            className={area}
            value={value.url ?? ""}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, url: e.target.value })}
          />
        </div>
      )}
      {deliverable !== "link" && (
        <div>
          <label htmlFor={`f-${q.id}`} className="mb-1 block text-sm font-semibold">
            Attach a file (PDF, ZIP, document or image, up to 10 MB)
          </label>
          <input
            id={`f-${q.id}`}
            type="file"
            disabled={disabled || busy}
            onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])}
          />
          <ul className="mt-2 text-sm">
            {files.map((f) => (
              <li key={f.id}>
                {f.name} ({Math.round(f.size / 1024)} KB)
              </li>
            ))}
          </ul>
          {busy && <p className="text-sm">Uploading...</p>}
          {err && (
            <p role="alert" className="text-sm text-pole-text">
              {err}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function FileInput(p: InputProps) {
  const { q, value, onChange, disabled } = p;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function upload(f: Blob, name: string) {
    setBusy(true);
    setErr("");
    try {
      const form = new FormData();
      form.set("file", f, name);
      const r = await tapi<{ id: string; name: string; size: number }>(p.token, `/files/${q.id}`, {
        form,
      });
      onChange({ ...value, file_id: r.id, filename: r.name, size: r.size });
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }
  const media = q.type === "video_answer" ? "video" : q.type === "audio_answer" ? "audio" : null;
  return (
    <div className="space-y-3">
      {media ? (
        <Recorder
          kind={media}
          disabled={disabled || busy}
          onDone={(b, n) => upload(b, n)}
          max={q.content.max_seconds ?? 120}
        />
      ) : (
        <div>
          <label htmlFor={`f-${q.id}`} className="mb-1 block text-sm font-semibold">
            Choose a file (up to {q.content.max_mb ?? 5} MB)
          </label>
          <input
            id={`f-${q.id}`}
            type="file"
            disabled={disabled || busy}
            onChange={(e) =>
              e.target.files?.[0] && upload(e.target.files[0], e.target.files[0].name)
            }
          />
        </div>
      )}
      {value.filename && <p className="text-sm">Saved: {value.filename}</p>}
      {busy && <p className="text-sm">Uploading...</p>}
      {err && (
        <p role="alert" className="text-sm text-pole-text">
          {err}
        </p>
      )}
      <div>
        <label htmlFor={`n-${q.id}`} className="mb-1 block text-sm">
          Note for the reviewer (optional)
        </label>
        <input
          id={`n-${q.id}`}
          className={area}
          value={value.note ?? ""}
          disabled={disabled}
          maxLength={500}
          onChange={(e) => onChange({ ...value, note: e.target.value })}
        />
      </div>
    </div>
  );
}

function Recorder({
  kind,
  max,
  disabled,
  onDone,
}: {
  kind: "video" | "audio";
  max: number;
  disabled: boolean;
  onDone(blob: Blob, name: string): void;
}) {
  const [rec, setRec] = useState<MediaRecorder | null>(null);
  const [secs, setSecs] = useState(0);
  const [err, setErr] = useState("");
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const supported = typeof window !== "undefined" && "MediaRecorder" in window;
  async function start() {
    setErr("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: kind === "video",
      });
      const r = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      r.ondataavailable = (e) => chunks.push(e.data);
      r.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (timer.current) clearInterval(timer.current);
        setRec(null);
        onDone(new Blob(chunks, { type: r.mimeType || "video/webm" }), `${kind}-answer.webm`);
      };
      r.start();
      setRec(r);
      setSecs(0);
      timer.current = setInterval(() => setSecs((s) => s + 1), 1000);
    } catch {
      setErr(
        "We could not use your camera or microphone. Check your browser permission, or use the upload below.",
      );
    }
  }
  useEffect(() => {
    if (rec && secs >= max) rec.stop();
  }, [secs, max, rec]);
  if (!supported)
    return (
      <p className="text-sm">
        Recording is not available in this browser. Please use a recent Chrome, Edge, Firefox or
        Safari.
      </p>
    );
  return (
    <div className="space-y-2">
      {rec ? (
        <Button type="button" variant="pole" onClick={() => rec.stop()}>
          Stop recording ({secs}s of {max}s)
        </Button>
      ) : (
        <Button type="button" disabled={disabled} onClick={start}>
          Start recording (up to {max} seconds)
        </Button>
      )}
      {err && (
        <p role="alert" className="text-sm text-pole-text">
          {err}
        </p>
      )}
    </div>
  );
}

export function FigmaInput({ q, value, onChange, disabled }: InputProps) {
  return (
    <div className="space-y-3">
      <div>
        <label htmlFor={`u-${q.id}`} className="mb-1 block text-sm font-semibold">
          Your Figma link (figma.com, share with view access)
        </label>
        <input
          id={`u-${q.id}`}
          type="url"
          inputMode="url"
          className={area}
          placeholder="https://www.figma.com/design/..."
          value={value.url ?? ""}
          disabled={disabled}
          onChange={(e) => onChange({ ...value, url: e.target.value })}
        />
      </div>
      <div>
        <label htmlFor={`n-${q.id}`} className="mb-1 block text-sm">
          Notes about your design (optional)
        </label>
        <textarea
          id={`n-${q.id}`}
          className={area}
          rows={4}
          maxLength={1000}
          value={value.note ?? ""}
          disabled={disabled}
          onChange={(e) => onChange({ ...value, note: e.target.value })}
        />
      </div>
    </div>
  );
}

export function TypingInput({ q, value, onChange, disabled }: InputProps) {
  const passage: string = q.content.passage ?? "";
  const seconds: number = q.content.seconds ?? 60;
  const typed: string = value.typed ?? "";
  const [now, setNow] = useState(Date.now());
  const startedAt = value.started_at ? new Date(value.started_at).getTime() : null;
  useEffect(() => {
    if (!startedAt) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [startedAt]);
  const elapsed = startedAt ? Math.min(seconds * 1000, now - startedAt) : 0;
  const over = !!value.finished || (startedAt != null && now - startedAt >= seconds * 1000);
  const m = typingMetrics(passage, typed, Math.max(1000, elapsed));
  return (
    <div className="space-y-3">
      <p
        className="rounded-lg border border-input bg-muted p-3 text-lg leading-relaxed"
        aria-label="Text to type"
      >
        {passage}
      </p>
      <label className="sr-only" htmlFor={`t-${q.id}`}>
        Type the text above here
      </label>
      <textarea
        id={`t-${q.id}`}
        className={area}
        rows={5}
        value={typed}
        disabled={disabled || over}
        spellCheck={false}
        autoComplete="off"
        onPaste={(e) => e.preventDefault()}
        onChange={(e) =>
          onChange({
            typed: e.target.value,
            started_at: value.started_at ?? new Date().toISOString(),
          })
        }
      />
      <p className="text-sm text-muted-foreground" aria-live="off">
        {over
          ? "Time is up for this typing test. "
          : startedAt
            ? ""
            : "The clock starts when you type your first letter. "}
        {Math.round(m.wpm)} words per minute, {Math.round(m.accuracy)}% accurate
      </p>
    </div>
  );
}

const SCENE_TOOLS = ["pen", "line", "rect", "ellipse", "text", "erase"] as const;
type Tool = (typeof SCENE_TOOLS)[number];
interface Shape {
  t: Tool;
  pts?: number[][];
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  s?: string;
}

/** A small drawing board (pen, line, box, ellipse, text, undo). Saves the shapes and a PNG so a reviewer sees it at once. */
export function WhiteboardInput({ q, value, onChange, disabled }: InputProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [tool, setTool] = useState<Tool>("pen");
  const shapes: Shape[] = useMemo(() => (value.scene?.shapes ?? []) as Shape[], [value.scene]);
  const drawing = useRef<Shape | null>(null);
  const W = 900;
  const H = 520;
  function paint(extra?: Shape | null) {
    const c = ref.current;
    if (!c) return;
    const g = c.getContext("2d")!;
    g.fillStyle = "#fff";
    g.fillRect(0, 0, W, H);
    g.strokeStyle = "#111";
    g.fillStyle = "#111";
    g.lineWidth = 2;
    g.lineCap = "round";
    g.font = "20px sans-serif";
    for (const s of extra ? [...shapes, extra] : shapes) {
      g.beginPath();
      if (s.t === "pen" && s.pts) {
        s.pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
        g.stroke();
      } else if (s.t === "line") {
        g.moveTo(s.x!, s.y!);
        g.lineTo(s.x! + s.w!, s.y! + s.h!);
        g.stroke();
      } else if (s.t === "rect") g.strokeRect(s.x!, s.y!, s.w!, s.h!);
      else if (s.t === "ellipse") {
        g.ellipse(
          s.x! + s.w! / 2,
          s.y! + s.h! / 2,
          Math.abs(s.w! / 2),
          Math.abs(s.h! / 2),
          0,
          0,
          Math.PI * 2,
        );
        g.stroke();
      } else if (s.t === "text") g.fillText(s.s ?? "", s.x!, s.y!);
    }
  }
  useEffect(() => paint(), [shapes]); // eslint-disable-line react-hooks/exhaustive-deps
  const at = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H];
  };
  function commit(next: Shape[]) {
    paint();
    const png = ref.current!.toDataURL("image/png");
    onChange({ scene: { v: 1, shapes: next }, png: png.length < 1_100_000 ? png : value.png });
  }
  function down(e: React.PointerEvent) {
    if (disabled) return;
    const [x, y] = at(e);
    if (tool === "text") {
      const s = window.prompt("Text");
      if (s) commit([...shapes, { t: "text", x, y, s: s.slice(0, 200) }]);
      return;
    }
    if (tool === "erase") {
      const hit = [...shapes].reverse().findIndex((s) => near(s, x, y));
      if (hit >= 0) {
        const idx = shapes.length - 1 - hit;
        commit(shapes.filter((_, i) => i !== idx));
      }
      return;
    }
    (e.target as Element).setPointerCapture(e.pointerId);
    drawing.current = tool === "pen" ? { t: "pen", pts: [[x, y]] } : { t: tool, x, y, w: 0, h: 0 };
  }
  function move(e: React.PointerEvent) {
    const d = drawing.current;
    if (!d) return;
    const [x, y] = at(e);
    if (d.t === "pen") d.pts!.push([x, y]);
    else {
      d.w = x - d.x!;
      d.h = y - d.y!;
    }
    paint(d);
  }
  function up() {
    const d = drawing.current;
    drawing.current = null;
    if (d) commit([...shapes, d].slice(-400));
  }
  return (
    <div className="space-y-2">
      <div role="toolbar" aria-label="Drawing tools" className="flex flex-wrap gap-2">
        {SCENE_TOOLS.map((t) => (
          <Button
            key={t}
            type="button"
            size="sm"
            variant={tool === t ? "default" : "outline"}
            aria-pressed={tool === t}
            onClick={() => setTool(t)}
          >
            {t === "rect" ? "box" : t}
          </Button>
        ))}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled || !shapes.length}
          onClick={() => commit(shapes.slice(0, -1))}
        >
          Undo
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled || !shapes.length}
          onClick={() => commit([])}
        >
          Clear
        </Button>
      </div>
      <canvas
        ref={ref}
        width={W}
        height={H}
        className="w-full touch-none rounded-lg border border-input bg-white"
        role="img"
        aria-label="Drawing board"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
      />
      <p className="text-xs text-muted-foreground">
        Draw with a mouse, finger or pen. If you prefer, you can describe your design in words in
        the box below.
      </p>
      <label className="sr-only" htmlFor={`wn-${q.id}`}>
        Notes
      </label>
      <textarea
        id={`wn-${q.id}`}
        className={area}
        rows={3}
        placeholder="Notes about your drawing (optional)"
        value={value.note ?? ""}
        disabled={disabled}
        maxLength={2000}
        onChange={(e) => onChange({ ...value, note: e.target.value })}
      />
    </div>
  );
}
function near(s: Shape, x: number, y: number) {
  if (s.t === "pen") return !!s.pts?.some(([a, b]) => Math.hypot(a - x, b - y) < 12);
  const x1 = Math.min(s.x!, s.x! + (s.w ?? 0)) - 10;
  const x2 = Math.max(s.x!, s.x! + (s.w ?? 0)) + 10;
  const y1 = Math.min(s.y!, s.y! + (s.h ?? 0)) - 24;
  const y2 = Math.max(s.y!, s.y! + (s.h ?? 0)) + 10;
  return x >= x1 && x <= x2 && y >= y1 && y <= y2;
}

const LANG_LABEL: Record<string, string> = {
  python: "Python",
  javascript: "JavaScript",
  typescript: "TypeScript",
  java: "Java",
  cpp: "C++",
  c: "C",
  csharp: "C#",
  go: "Go",
  rust: "Rust",
  ruby: "Ruby",
  php: "PHP",
  kotlin: "Kotlin",
  swift: "Swift",
  sql: "SQL",
  bash: "Bash",
};

export function CodingInput({ q, value, onChange, disabled, token, onPaste }: InputProps) {
  const langs: string[] = q.content.languages ?? [];
  const lang: string = value.language ?? langs[0];
  const source: string = value.source ?? (q.content.starter ?? {})[lang] ?? "";
  const [run, setRun] = useState<any>(q.last_run ?? null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function go(full: boolean) {
    setBusy(true);
    setErr("");
    try {
      setRun(await tapi(token, `/run/${q.id}`, { body: { language: lang, source, full } }));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }
  const lines = source.split("\n").length;
  return (
    <div className="space-y-3">
      {(q.content.samples ?? []).length > 0 && (
        <details open className="rounded-lg border border-input bg-muted p-3 text-sm">
          <summary className="cursor-pointer font-semibold">Examples</summary>
          {(q.content.samples as any[]).map((s, i) => (
            <div key={i} className="mt-2 grid gap-2 sm:grid-cols-2">
              <pre
                className="overflow-auto rounded bg-card p-2"
                aria-label={`Example ${i + 1} input`}
              >
                {s.input}
              </pre>
              <pre
                className="overflow-auto rounded bg-card p-2"
                aria-label={`Example ${i + 1} expected output`}
              >
                {s.expected}
              </pre>
            </div>
          ))}
        </details>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`l-${q.id}`} className="text-sm font-semibold">
          Language
        </label>
        <select
          id={`l-${q.id}`}
          className="h-9 rounded-lg border border-input bg-card px-2 text-sm"
          value={lang}
          disabled={disabled}
          onChange={(e) =>
            onChange({
              language: e.target.value,
              source: value.source ?? (q.content.starter ?? {})[e.target.value] ?? "",
            })
          }
        >
          {langs.map((l) => (
            <option key={l} value={l}>
              {LANG_LABEL[l] ?? l}
            </option>
          ))}
        </select>
      </div>
      <div className="flex rounded-lg border border-input bg-card focus-within:ring-2 focus-within:ring-ring">
        <pre
          aria-hidden="true"
          className="select-none border-r border-input px-2 py-3 text-right font-mono text-sm text-muted-foreground"
        >
          {Array.from({ length: Math.max(lines, 12) }, (_, i) => i + 1).join("\n")}
        </pre>
        <label className="sr-only" htmlFor={`code-${q.id}`}>
          Your code. Press Escape then Tab to leave the editor.
        </label>
        <textarea
          id={`code-${q.id}`}
          className="min-h-72 w-full resize-y bg-transparent p-3 font-mono text-sm outline-none"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          wrap="off"
          value={source}
          disabled={disabled}
          onPaste={(e) => onPaste?.(e.clipboardData.getData("text").length)}
          onKeyDown={(e) => {
            if (e.key === "Tab" && !e.shiftKey && !(e as any).escaped) {
              e.preventDefault();
              const t = e.currentTarget;
              const a = t.selectionStart;
              const next = source.slice(0, a) + "    " + source.slice(t.selectionEnd);
              onChange({ language: lang, source: next });
              requestAnimationFrame(() => t.setSelectionRange(a + 4, a + 4));
            }
          }}
          onChange={(e) => onChange({ language: lang, source: e.target.value })}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={disabled || busy}
          onClick={() => go(false)}
        >
          {busy ? "Running..." : "Run the examples"}
        </Button>
        <Button type="button" disabled={disabled || busy} onClick={() => go(true)}>
          Check against all tests
        </Button>
      </div>
      {err && (
        <p role="alert" className="text-sm text-pole-text">
          {err}
        </p>
      )}
      {run && (
        <div
          className="rounded-lg border border-input bg-card p-3 text-sm"
          role="status"
          aria-live="polite"
        >
          {run.message && <p className="mb-1">{run.message}</p>}
          <p className="font-semibold">
            {run.passed} of {run.total} example tests passed
            {run.hidden ? `, ${run.hidden.passed} of ${run.hidden.total} hidden tests passed` : ""}
          </p>
          {(run.visible ?? []).map((c: any, i: number) => (
            <details key={i} className="mt-1">
              <summary className="cursor-pointer">
                Example {i + 1}: {c.status === "accepted" ? "passed" : "not yet"}
              </summary>
              <pre className="mt-1 overflow-auto rounded bg-muted p-2">
                {`input:\n${c.input ?? ""}\nexpected:\n${c.expected ?? ""}\nyour output:\n${c.output ?? ""}${c.error ? `\nerror:\n${c.error}` : ""}`}
              </pre>
            </details>
          ))}
        </div>
      )}
    </div>
  );
}

export function answerInput(q: TestQuestion): (p: InputProps) => React.ReactNode {
  switch (q.type) {
    case "mcq_single":
    case "mcq_multiple":
    case "situational":
      return (p) => <ChoiceInput {...p} />;
    case "short_answer":
    case "long_answer":
    case "case_study":
      return (p) => <TextInput {...p} />;
    case "take_home":
      return (p) => <TakeHomeInput {...p} />;
    case "typing":
      return (p) => <TypingInput {...p} />;
    case "coding":
      return (p) => <CodingInput {...p} />;
    case "whiteboard":
      return (p) => <WhiteboardInput {...p} />;
    case "figma_link":
      return (p) => <FigmaInput {...p} />;
    default:
      return (p) => <FileInput {...p} />;
  }
}

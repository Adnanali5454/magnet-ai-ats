/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Candidate portal v1 (plan 7.13): application status, upcoming interviews, documents to upload, messages, the offer, and "my data".
 * Magic link or 6 digit code, no password. Everything shown is the candidate's own.
 */
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { PublicShell } from "./PublicShell";

class PErr extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}
async function p<T>(
  path: string,
  init?: { method?: string; body?: unknown; raw?: BodyInit; headers?: Record<string, string> },
): Promise<T> {
  const res = await fetch(`/api/portal${path}`, {
    method: init?.method ?? "GET",
    credentials: "same-origin",
    headers: {
      ...(init?.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
    body: init?.raw ?? (init?.body === undefined ? undefined : JSON.stringify(init.body)),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new PErr(j.error ?? `Something went wrong (${res.status})`, res.status);
  return j as T;
}
const cls = "h-10 w-full rounded-lg border border-input bg-card px-3 text-sm";
const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "";
const money = (n: number, cur: string) =>
  new Intl.NumberFormat(cur === "INR" ? "en-IN" : "en-US", {
    style: "currency",
    currency: cur,
    maximumFractionDigits: 0,
  }).format(n);

function SignIn() {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [msg, setMsg] = useState<string | null>(
    new URLSearchParams(window.location.search).get("error")
      ? "That link did not work. Ask for a new one."
      : null,
  );
  const ask = async () => {
    setMsg(null);
    const r = await fetch("/api/candidate/login-request", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, next: "/me" }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.ok) setSent(true);
    else setMsg(j.error ?? "Enter a valid email address");
  };
  const verify = async () => {
    setMsg(null);
    const r = await fetch("/api/candidate/login-verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, code }),
    });
    if (r.ok) window.location.href = "/me";
    else setMsg((await r.json().catch(() => ({}))).error ?? "That code did not work");
  };
  return (
    <div className="surface-card mx-auto max-w-md space-y-4 p-6">
      <h1 className="text-xl font-bold">Your application</h1>
      <p className="text-sm text-muted-foreground">
        No password. We email you a link and a 6 digit code.
      </p>
      <label className="block text-sm">
        <span className="mb-1 block font-semibold">Your email</span>
        <input
          type="email"
          className={cls}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="email"
        />
      </label>
      {!sent && (
        <Button disabled={!email} onClick={ask}>
          Send me a link
        </Button>
      )}
      {sent && (
        <>
          <p className="text-sm" role="status">
            If that address is in our system, we sent a link and a code. Open the link, or type the
            code here.
          </p>
          <label className="block text-sm">
            <span className="mb-1 block font-semibold">6 digit code</span>
            <input
              inputMode="numeric"
              className={cls}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
          <Button disabled={code.length !== 6} onClick={verify}>
            Sign in
          </Button>
        </>
      )}
      {msg && (
        <p role="alert" className="text-sm text-pole-text">
          {msg}
        </p>
      )}
    </div>
  );
}

const TABS = [
  ["applications", "Applications"],
  ["interviews", "Interviews"],
  ["documents", "Documents"],
  ["messages", "Messages"],
  ["offer", "Offer"],
  ["data", "My data"],
] as const;

export function Portal() {
  const [me, setMe] = useState<"loading" | "out" | any>("loading");
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("applications");
  const load = useCallback(() => {
    p<any>("/summary")
      .then(setMe)
      .catch((e) => setMe(e.status === 401 ? "out" : { error: e.message }));
  }, []);
  useEffect(load, [load]);
  if (me === "loading")
    return (
      <PublicShell>
        <p role="status">Loading...</p>
      </PublicShell>
    );
  if (me === "out")
    return (
      <PublicShell>
        <SignIn />
      </PublicShell>
    );
  if (me.error)
    return (
      <PublicShell>
        <p role="alert">{me.error}</p>
      </PublicShell>
    );
  const badge: Record<string, number> = {
    documents: me.open_documents,
    messages: me.unread_messages,
    offer: me.open_offers,
  };
  return (
    <PublicShell title={me.email} wide>
      <div className="mb-4 flex items-center justify-between gap-3">
        <h1 className="text-xl font-bold">Hello{me.name ? `, ${me.name.split(" ")[0]}` : ""}</h1>
        <Button
          variant="ghost"
          size="sm"
          onClick={async () => {
            await fetch("/api/candidate/logout", { method: "POST" });
            window.location.href = "/me";
          }}
        >
          Sign out
        </Button>
      </div>
      <div
        role="tablist"
        aria-label="Your pages"
        className="mb-5 flex gap-1 overflow-x-auto rounded-xl bg-muted p-1"
      >
        {TABS.map(([k, label]) => (
          <button
            key={k}
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={`whitespace-nowrap rounded-lg px-4 py-1.5 text-sm font-semibold ${tab === k ? "bg-card shadow-sm" : "text-muted-foreground"}`}
          >
            {label}
            {badge[k] ? (
              <span className="ml-1.5 rounded-full bg-pole px-1.5 text-xs text-white">
                {badge[k]}
              </span>
            ) : null}
          </button>
        ))}
      </div>
      {tab === "applications" && <Applications me={me} />}
      {tab === "interviews" && <Interviews />}
      {tab === "documents" && <Documents onChange={load} />}
      {tab === "messages" && <Messages apps={me.applications} onChange={load} />}
      {tab === "offer" && <Offers onChange={load} />}
      {tab === "data" && <MyData />}
    </PublicShell>
  );
}

function Applications({ me }: { me: any }) {
  if (!me.applications.length)
    return (
      <p className="surface-card p-5 text-sm">
        We could not find an application for this email yet.
      </p>
    );
  return (
    <ul className="space-y-3">
      {me.applications.map((a: any) => (
        <li key={a.id} className="surface-card flex flex-wrap items-center gap-3 p-4">
          <div className="min-w-48 flex-1">
            <div className="font-semibold">{a.job_title}</div>
            <div className="text-xs text-muted-foreground">Applied {when(a.applied_at)}</div>
          </div>
          <Badge
            variant={
              a.status === "hired"
                ? "success"
                : a.status === "closed"
                  ? "muted"
                  : a.status === "offer"
                    ? "warning"
                    : "default"
            }
          >
            {a.status_label}
          </Badge>
        </li>
      ))}
    </ul>
  );
}

function Interviews() {
  const [rows, setRows] = useState<any[] | null>(null);
  useEffect(() => {
    p<any>("/interviews")
      .then((r) => setRows(r.interviews))
      .catch(() => setRows([]));
  }, []);
  if (!rows) return <p role="status">Loading...</p>;
  if (!rows.length)
    return (
      <p className="surface-card p-5 text-sm">
        No interviews are booked right now. We will tell you when one is.
      </p>
    );
  return (
    <ul className="space-y-3">
      {rows.map((i) => (
        <li key={i.id} className="surface-card space-y-1 p-4 text-sm">
          <div className="font-semibold">
            {i.title} <span className="font-normal text-muted-foreground">for {i.job_title}</span>
          </div>
          <div>
            {when(i.starts_at)} to {when(i.ends_at)} ({i.timezone})
          </div>
          {i.location && <div>Where: {i.location}</div>}
          {i.meeting_url && (
            <div>
              <a className="underline" href={i.meeting_url} rel="noopener noreferrer">
                Join the meeting
              </a>
            </div>
          )}
          {i.manage_link && (
            <div>
              <a className="underline" href={i.manage_link}>
                Change the time
              </a>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function Documents({ onChange }: { onChange: () => void }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => {
    p<any>("/documents")
      .then((r) => setRows(r.documents))
      .catch((e) => setErr(e.message));
  }, []);
  useEffect(load, [load]);
  const upload = async (id: string, file: File) => {
    setErr(null);
    setBusy(id);
    try {
      await p(`/documents/${id}`, {
        method: "POST",
        raw: file,
        headers: {
          "x-file-name": encodeURIComponent(file.name),
          "content-type": file.type || "application/octet-stream",
        },
      });
      load();
      onChange();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(null);
    }
  };
  if (!rows) return <p role="status">Loading...</p>;
  if (!rows.length) return <p className="surface-card p-5 text-sm">Nothing to upload right now.</p>;
  return (
    <div className="space-y-3">
      {err && (
        <p role="alert" className="text-sm text-pole-text">
          {err}
        </p>
      )}
      <ul className="space-y-3">
        {rows.map((d) => (
          <li key={d.id} className="surface-card space-y-2 p-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-48 flex-1 font-semibold">{d.label}</span>
              <Badge
                variant={
                  d.status === "accepted"
                    ? "success"
                    : d.status === "rejected"
                      ? "pole"
                      : d.status === "uploaded"
                        ? "warning"
                        : "muted"
                }
              >
                {d.status === "requested"
                  ? "Please upload"
                  : d.status === "uploaded"
                    ? "Received, we will check it"
                    : d.status === "accepted"
                      ? "Accepted"
                      : "Please upload again"}
              </Badge>
            </div>
            <div className="text-xs text-muted-foreground">
              {d.job_title} · {d.required ? "required" : "optional"} · up to {d.max_mb} MB ·{" "}
              {d.accept.map((a: string) => (a === "pdf" ? "PDF" : "photo or scan")).join(" or ")}
            </div>
            {d.review_note && <p className="text-pole-text">{d.review_note}</p>}
            {d.status !== "accepted" && (
              <label className="inline-block">
                <span className="sr-only">Choose a file for {d.label}</span>
                <input
                  type="file"
                  accept="application/pdf,image/*"
                  disabled={busy === d.id}
                  onChange={(e) => e.target.files?.[0] && upload(d.id, e.target.files[0])}
                />
              </label>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Messages({ apps, onChange }: { apps: any[]; onChange: () => void }) {
  const [app, setApp] = useState(apps[0]?.id ?? "");
  const [rows, setRows] = useState<any[] | null>(null);
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => {
    if (!app) return;
    p<any>(`/messages?application_id=${app}`)
      .then((r) => {
        setRows(r.messages);
        onChange();
      })
      .catch((e) => setErr(e.message));
  }, [app, onChange]);
  useEffect(load, [load]);
  if (!apps.length) return <p className="surface-card p-5 text-sm">No messages yet.</p>;
  const send = async () => {
    setErr(null);
    try {
      await p("/messages", { method: "POST", body: { application_id: app, body: text } });
      setText("");
      load();
    } catch (e: any) {
      setErr(e.message);
    }
  };
  return (
    <div className="space-y-3">
      {apps.length > 1 && (
        <select
          aria-label="Which application"
          className={cls}
          value={app}
          onChange={(e) => setApp(e.target.value)}
        >
          {apps.map((a) => (
            <option key={a.id} value={a.id}>
              {a.job_title}
            </option>
          ))}
        </select>
      )}
      <ul className="space-y-2">
        {(rows ?? []).map((m) => (
          <li
            key={m.id}
            className={`rounded-lg p-3 text-sm ${m.direction === "from_candidate" ? "ml-8 bg-accent/60" : "mr-8 bg-muted/60"}`}
          >
            <div className="text-xs text-muted-foreground">
              {m.direction === "from_candidate" ? "You" : m.author} · {when(m.at)}
            </div>
            <p className="whitespace-pre-wrap">{m.body}</p>
          </li>
        ))}
        {rows && !rows.length && (
          <li className="text-sm text-muted-foreground">No messages yet. Write to us below.</li>
        )}
      </ul>
      <textarea
        aria-label="Your message"
        className="h-24 w-full rounded-lg border border-input bg-card p-2 text-sm"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {err && (
        <p role="alert" className="text-sm text-pole-text">
          {err}
        </p>
      )}
      <Button disabled={!text.trim()} onClick={send}>
        Send
      </Button>
    </div>
  );
}

function Offers({ onChange }: { onChange: () => void }) {
  const [list, setList] = useState<any[] | null>(null);
  const [open, setOpen] = useState<any>(null);
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => {
    p<any>("/offers")
      .then((r) => setList(r.offers))
      .catch((e) => setErr(e.message));
  }, []);
  useEffect(load, [load]);
  const show = async (id: string) => {
    setErr(null);
    setNote("");
    try {
      setOpen(await p<any>(`/offers/${id}`));
      onChange();
      load();
    } catch (e: any) {
      setErr(e.message);
    }
  };
  const answer = async (action: string) => {
    setErr(null);
    try {
      setOpen(
        await p<any>(`/offers/${open.id}/respond`, { method: "POST", body: { action, note } }),
      );
      setNote("");
      load();
      onChange();
    } catch (e: any) {
      setErr(e.message);
    }
  };
  if (!list) return <p role="status">Loading...</p>;
  if (!list.length)
    return (
      <p className="surface-card p-5 text-sm">
        No offer yet. When we have one for you, it appears here.
      </p>
    );
  return (
    <div className="space-y-4">
      {err && (
        <p role="alert" className="text-sm text-pole-text">
          {err}
        </p>
      )}
      <ul className="space-y-3">
        {list.map((o) => (
          <li key={o.id} className="surface-card flex flex-wrap items-center gap-3 p-4">
            <div className="min-w-48 flex-1">
              <div className="font-semibold">{o.designation}</div>
              <div className="text-xs text-muted-foreground">{o.job_title}</div>
            </div>
            <Badge
              variant={
                o.status === "signed"
                  ? "success"
                  : o.status === "sent" || o.status === "viewed"
                    ? "warning"
                    : "muted"
              }
            >
              {o.status_label}
            </Badge>
            <Button size="sm" variant="outline" onClick={() => show(o.id)}>
              Open
            </Button>
          </li>
        ))}
      </ul>
      {open && (
        <article className="surface-card space-y-4 p-5" aria-label="Your offer">
          <h2 className="text-lg font-bold">{open.designation}</h2>
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted-foreground">Joining date</dt>
              <dd>{open.joining_date ?? "To be agreed"}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Location</dt>
              <dd>{open.location ?? ""}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Probation</dt>
              <dd>{open.probation_months} months</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Valid until</dt>
              <dd>{when(open.valid_until)}</dd>
            </div>
          </dl>
          {open.compensation && (
            <div className="space-y-1 text-sm">
              <div className="font-semibold">
                {money(open.compensation.annual_ctc, open.compensation.currency)} a year
              </div>
              <ul>
                {open.compensation.components.map((c: any) => (
                  <li key={c.name} className="flex justify-between">
                    <span>{c.name}</span>
                    <span>{money(c.annual, open.compensation.currency)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {open.letter && (
            <pre className="whitespace-pre-wrap rounded-lg bg-muted/50 p-4 font-sans text-sm">
              {open.letter}
            </pre>
          )}
          {open.status === "signed" && (
            <p className="font-semibold text-success-text">
              You signed this letter. Welcome aboard.
            </p>
          )}
          {open.can_respond && (
            <div className="space-y-3">
              {open.your_answer === "accepted" && (
                <p className="rounded-lg bg-success/15 p-3 text-sm">
                  Thank you for saying yes. Sign the letter to finish.
                </p>
              )}
              {open.signing_url && (
                <a
                  className="inline-block rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
                  href={open.signing_url}
                  rel="noopener noreferrer"
                >
                  Sign the letter
                </a>
              )}
              <label className="block text-sm">
                <span className="mb-1 block font-semibold">
                  A note (needed to decline or ask for a change)
                </span>
                <textarea
                  className="h-20 w-full rounded-lg border border-input bg-card p-2"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </label>
              <div className="flex flex-wrap gap-2">
                {open.your_answer !== "accepted" && (
                  <Button onClick={() => answer("accept")}>Yes, I accept</Button>
                )}
                <Button variant="outline" disabled={!note.trim()} onClick={() => answer("counter")}>
                  Ask for a change
                </Button>
                <Button variant="pole" disabled={!note.trim()} onClick={() => answer("decline")}>
                  Decline
                </Button>
              </div>
            </div>
          )}
        </article>
      )}
    </div>
  );
}

function MyData() {
  const [d, setD] = useState<any>(null);
  const [c, setC] = useState<any[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(() => {
    p<any>("/my-data")
      .then(setD)
      .catch(() => undefined);
    p<any>("/consents")
      .then((r) => setC(r.consents))
      .catch(() => undefined);
  }, []);
  useEffect(load, [load]);
  const ask = async (kind: string) => {
    const r = await p<any>("/my-data/request", { method: "POST", body: { kind } }).catch((e) => ({
      error: e.message,
    }));
    setMsg(
      r.error ??
        (r.already_open
          ? "You already have an open request. We will answer within 30 days."
          : "Thank you. We will answer within 30 days."),
    );
    load();
  };
  const toggle = async (purpose: string, given: boolean) => {
    const r = await p<any>("/consents", { method: "POST", body: { purpose, given } });
    setC(r.consents);
  };
  if (!d) return <p role="status">Loading...</p>;
  return (
    <div className="space-y-5">
      <section className="surface-card space-y-2 p-5">
        <h2 className="text-base font-bold">What we hold about you</h2>
        <ul className="list-disc pl-5 text-sm">
          {d.holds.map((h: any) => (
            <li key={h.what}>
              {h.what}: {h.count}
            </li>
          ))}
        </ul>
        <p className="text-sm text-muted-foreground">{d.retention}</p>
      </section>
      <section className="surface-card space-y-3 p-5">
        <h2 className="text-base font-bold">Your choices</h2>
        {c.map((x) => (
          <label key={x.purpose} className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={x.given}
              onChange={(e) => toggle(x.purpose, e.target.checked)}
            />
            <span>{x.text}</span>
          </label>
        ))}
      </section>
      <section className="surface-card space-y-3 p-5">
        <h2 className="text-base font-bold">Ask the HR team</h2>
        <p className="text-sm text-muted-foreground">{d.how}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => ask("access")}>
            Send me a copy of my data
          </Button>
          <Button variant="outline" onClick={() => ask("correct")}>
            Correct something
          </Button>
          <Button variant="outline" onClick={() => ask("erase")}>
            Delete my data
          </Button>
        </div>
        {msg && (
          <p role="status" className="text-sm">
            {msg}
          </p>
        )}
        {d.requests.length > 0 && (
          <ul className="text-sm">
            {d.requests.map((r: any) => (
              <li key={r.id}>
                {r.kind} request: {r.status}, due {when(r.due_at)}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

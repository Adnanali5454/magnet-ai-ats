/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DRIVE_STATUS_TEXT, PublicShell, Stat } from "./shared";

async function call(path: string, init?: RequestInit) {
  const r = await fetch(`/api/campus/tpo${path}`, init);
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(b.error ?? "Something went wrong.");
  return b;
}

/** Asks for a new link by e-mail. The answer is the same for every address. */
export function TpoRequest() {
  const [email, setEmail] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  return (
    <PublicShell>
      <h1 className="mt-3 font-display text-2xl font-semibold">Placement officer portal</h1>
      <p className="text-sm text-muted-foreground">
        Enter your college email and we send you a link that works for a day.
      </p>
      <form
        className="surface-card mt-4 space-y-3 p-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setErr(null);
          try {
            const b = await call("/request-link", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ email }),
            });
            setMsg(b.message);
          } catch (x) {
            setErr(x instanceof Error ? x.message : "Please try again.");
          }
        }}
      >
        <label className="block text-sm">
          <span className="mb-1 block font-semibold">Email</span>
          <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <Button type="submit">Send me a link</Button>
        {msg && (
          <p role="status" className="text-sm">
            {msg}
          </p>
        )}
        {err && (
          <p role="alert" className="text-sm text-pole-text">
            {err}
          </p>
        )}
      </form>
    </PublicShell>
  );
}

export function TpoPortal({ token }: { token: string }) {
  const [home, setHome] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = () =>
    call(`/${token}`)
      .then(setHome)
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);
  return (
    <PublicShell>
      {error && !home && (
        <p role="alert" className="mt-6 rounded-lg bg-pole/10 p-4 text-sm text-pole-text">
          {error}
        </p>
      )}
      {home && (
        <>
          <h1 className="mt-3 font-display text-2xl font-semibold" data-testid="tpo-college">
            {home.college}
          </h1>
          <p className="text-sm text-muted-foreground">
            Hello {home.contact}. You see the students of your college only.
          </p>
          {home.drives.length === 0 && (
            <p className="mt-6 text-sm text-muted-foreground">No drives for your college yet.</p>
          )}
          <ul className="mt-4 space-y-3">
            {home.drives.map((d: any) => (
              <li key={d.id} className="surface-card p-4" data-testid="tpo-drive">
                <button
                  className="flex w-full flex-wrap items-center justify-between gap-2 text-left"
                  aria-expanded={open === d.id}
                  onClick={() => setOpen(open === d.id ? null : d.id)}
                >
                  <strong>{d.name}</strong>
                  <Badge>{DRIVE_STATUS_TEXT[d.status] ?? d.status}</Badge>
                </button>
                <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Stat label="Registered" value={d.registered} />
                  <Stat label="Waiting for you" value={d.pending_approval} />
                  <Stat label="Test invited" value={d.invited} />
                  <Stat label="Shortlisted" value={d.shortlisted ?? "Not yet"} />
                </div>
                {open === d.id && <DriveStudents token={token} drive={d} onChange={load} />}
              </li>
            ))}
          </ul>
        </>
      )}
    </PublicShell>
  );
}

function DriveStudents({
  token,
  drive,
  onChange,
}: {
  token: string;
  drive: any;
  onChange: () => void;
}) {
  const [data, setData] = useState<any>(null);
  const [text, setText] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () =>
    call(`/${token}/drives/${drive.id}/students`)
      .then(setData)
      .catch((e: Error) => setErr(e.message));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drive.id]);
  /** One student per line: name, email, phone, roll number, branch. */
  const rows = () =>
    text
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const [name, email, phone, roll_no, branch] = l.split(",").map((x) => x.trim());
        return {
          name,
          email,
          phone: phone || undefined,
          roll_no: roll_no || undefined,
          branch: branch || undefined,
        };
      });
  async function upload() {
    setErr(null);
    try {
      const r = await call(`/${token}/drives/${drive.id}/students`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ rows: rows() }),
      });
      setMsg(
        `${r.added} added, ${r.already_registered} already registered, ${r.repeated_in_file} repeated in your list, ${r.invalid.length} to check.`,
      );
      setText("");
      load();
      onChange();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Please try again.");
    }
  }
  async function approve() {
    setErr(null);
    try {
      const r = await call(`/${token}/drives/${drive.id}/approve`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ all_pending: true }),
      });
      setMsg(`${r.approved} students approved.`);
      load();
      onChange();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Please try again.");
    }
  }
  return (
    <div className="mt-4 space-y-4">
      {drive.needs_approval && drive.pending_approval > 0 && (
        <div className="flex items-center gap-3 rounded-lg bg-warning/20 p-3 text-sm">
          <span>{drive.pending_approval} students wait for your approval.</span>
          <Button size="sm" onClick={approve}>
            Approve all
          </Button>
        </div>
      )}
      <section>
        <h3 className="mb-1 text-sm font-semibold">Upload your student list</h3>
        <p className="mb-1 text-xs text-muted-foreground">
          One student per line: name, email, phone, roll number, branch.
        </p>
        <textarea
          aria-label="Student list"
          className="h-24 w-full rounded-lg border border-input bg-card p-2 text-sm"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <Button size="sm" className="mt-1" disabled={!text.trim()} onClick={upload}>
          Add these students
        </Button>
      </section>
      {msg && (
        <p role="status" className="text-sm">
          {msg}
        </p>
      )}
      {err && (
        <p role="alert" className="text-sm text-pole-text">
          {err}
        </p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className="py-1 pr-3">Name</th>
              <th className="pr-3">Roll no</th>
              <th className="pr-3">Branch</th>
              <th className="pr-3">Status</th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody>
            {(data?.students ?? []).map((s: any) => (
              <tr key={s.id} className="border-t" data-testid="tpo-student">
                <td className="py-1 pr-3 font-semibold">{s.name}</td>
                <td className="pr-3">{s.roll_no}</td>
                <td className="pr-3">{s.branch}</td>
                <td className="pr-3">{s.status}</td>
                <td>
                  {s.result
                    ? `${s.result.replace("_", " ")}${s.test_percent != null ? ` (${s.test_percent}%)` : ""}`
                    : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

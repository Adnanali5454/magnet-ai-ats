/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useState } from "react";
import { Field } from "@/components/ats/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PublicShell } from "./shared";

/** The drive microsite: what the job already makes public, and the registration form. No login. */
export function PublicDrivePage({ slug }: { slug: string }) {
  const [drive, setDrive] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ message: string; reference: string; status: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({
    name: "",
    email: "",
    phone: "",
    roll_no: "",
    branch: "",
    grad_year: "",
    cgpa: "",
    consent: false,
    whatsapp_ok: false,
    website: "",
  });
  useEffect(() => {
    fetch(`/api/campus/drive/${slug}`)
      .then(async (r) => {
        const b = await r.json();
        if (!r.ok) throw new Error(b.error ?? "This drive page is not available.");
        setDrive(b);
      })
      .catch((e: Error) => setError(e.message));
  }, [slug]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/campus/drive/${slug}/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: f.name,
          email: f.email,
          phone: f.phone || undefined,
          roll_no: f.roll_no || undefined,
          branch: f.branch || undefined,
          grad_year: f.grad_year ? Number(f.grad_year) : undefined,
          cgpa: f.cgpa ? Number(f.cgpa) : undefined,
          consent: f.consent,
          whatsapp_ok: f.whatsapp_ok,
          website: f.website,
        }),
      });
      const b = await r.json();
      if (!r.ok) throw new Error(b.error ?? "Please check the form and try again.");
      setDone(b);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const site = drive?.microsite ?? {};
  const reg = drive?.registration;
  return (
    <PublicShell>
      {!drive && error && (
        <p role="alert" className="mt-6 rounded-lg bg-pole/10 p-4 text-sm text-pole-text">
          {error}
        </p>
      )}
      {drive && (
        <>
          <h1 className="mt-3 font-display text-3xl font-semibold" data-testid="drive-headline">
            {site.headline ?? drive.name}
          </h1>
          <p className="mt-1 text-muted-foreground">{site.subhead ?? drive.college}</p>
          {site.about_role && <p className="mt-4 whitespace-pre-line">{site.about_role}</p>}
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            {site.skills?.length > 0 && (
              <section className="surface-card p-4">
                <h2 className="mb-1 font-semibold">Skills we look for</h2>
                <ul className="list-disc pl-5 text-sm">
                  {site.skills.map((s: string) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              </section>
            )}
            {site.how_it_works?.length > 0 && (
              <section className="surface-card p-4">
                <h2 className="mb-1 font-semibold">How it works</h2>
                <ol className="list-decimal pl-5 text-sm">
                  {site.how_it_works.map((s: string) => (
                    <li key={s}>{s}</li>
                  ))}
                </ol>
              </section>
            )}
            {site.eligibility?.length > 0 && (
              <section className="surface-card p-4">
                <h2 className="mb-1 font-semibold">Who can join</h2>
                <ul className="list-disc pl-5 text-sm">
                  {site.eligibility.map((s: string) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              </section>
            )}
            {site.what_to_bring?.length > 0 && (
              <section className="surface-card p-4">
                <h2 className="mb-1 font-semibold">What to bring</h2>
                <ul className="list-disc pl-5 text-sm">
                  {site.what_to_bring.map((s: string) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              </section>
            )}
          </div>

          <section className="mt-6" aria-labelledby="reg-h">
            <h2 id="reg-h" className="font-display text-xl font-semibold">
              Register
            </h2>
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {reg.message}
            </p>
            {done ? (
              <p
                role="status"
                className="mt-3 rounded-lg bg-success/15 p-4 text-sm text-success-text"
                data-testid="registered"
              >
                {done.message} Your reference is <strong>{done.reference}</strong>.
              </p>
            ) : reg.state === "closed" || reg.state === "not_open" ? null : (
              <form onSubmit={submit} className="surface-card mt-3 space-y-3 p-4" data-ready="true">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Full name">
                    <Input
                      required
                      value={f.name}
                      onChange={(e) => setF({ ...f, name: e.target.value })}
                      autoComplete="name"
                    />
                  </Field>
                  <Field label="Email">
                    <Input
                      required
                      type="email"
                      value={f.email}
                      onChange={(e) => setF({ ...f, email: e.target.value })}
                      autoComplete="email"
                    />
                  </Field>
                  <Field label="Phone (WhatsApp if you can)">
                    <Input
                      value={f.phone}
                      onChange={(e) => setF({ ...f, phone: e.target.value })}
                      autoComplete="tel"
                    />
                  </Field>
                  <Field label="Roll number">
                    <Input
                      value={f.roll_no}
                      onChange={(e) => setF({ ...f, roll_no: e.target.value })}
                    />
                  </Field>
                  <Field label="Branch">
                    <Input
                      value={f.branch}
                      onChange={(e) => setF({ ...f, branch: e.target.value })}
                    />
                  </Field>
                  <Field label="Graduation year">
                    <Input
                      type="number"
                      value={f.grad_year}
                      onChange={(e) => setF({ ...f, grad_year: e.target.value })}
                    />
                  </Field>
                  <Field label="CGPA (out of 10)">
                    <Input
                      type="number"
                      step="0.01"
                      min={0}
                      max={10}
                      value={f.cgpa}
                      onChange={(e) => setF({ ...f, cgpa: e.target.value })}
                    />
                  </Field>
                </div>
                {/* a robot fills every field; a person never sees this one */}
                <div className="hidden" aria-hidden="true">
                  <label>
                    Website
                    <input
                      tabIndex={-1}
                      autoComplete="off"
                      value={f.website}
                      onChange={(e) => setF({ ...f, website: e.target.value })}
                    />
                  </label>
                </div>
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={f.consent}
                    onChange={(e) => setF({ ...f, consent: e.target.checked })}
                  />
                  <span>
                    I agree that our company may use these details to consider my application for
                    this drive and contact me about it.
                  </span>
                </label>
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={f.whatsapp_ok}
                    onChange={(e) => setF({ ...f, whatsapp_ok: e.target.checked })}
                  />
                  <span>
                    You may also message me on WhatsApp about this drive. I can reply STOP at any
                    time.
                  </span>
                </label>
                {error && (
                  <p role="alert" className="text-sm text-pole-text">
                    {error}
                  </p>
                )}
                <Button type="submit" disabled={busy || !f.consent || !f.name || !f.email}>
                  {reg.state === "late" ? "Join the waiting list" : "Register"}
                </Button>
              </form>
            )}
          </section>
          {site.faq?.length > 0 && (
            <section className="mt-8">
              <h2 className="font-display text-xl font-semibold">Questions</h2>
              <dl className="mt-2 space-y-3 text-sm">
                {site.faq.map((q: any) => (
                  <div key={q.q}>
                    <dt className="font-semibold">{q.q}</dt>
                    <dd className="text-muted-foreground">{q.a}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
        </>
      )}
    </PublicShell>
  );
}

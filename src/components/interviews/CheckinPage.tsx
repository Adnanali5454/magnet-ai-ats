import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

interface Drive {
  name: string;
  location: string | null;
  status: string;
  starts_at: string;
  timezone: string;
}

export function CheckinPage({ token }: { token: string }) {
  const [drive, setDrive] = useState<Drive | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [num, setNum] = useState("");
  const [last4, setLast4] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ name: string; token: number; message: string } | null>(
    null,
  );

  useEffect(() => {
    fetch(`/api/interviews/checkin/${token}`)
      .then(async (r) => {
        const b = await r.json();
        if (!r.ok) throw new Error(b.error ?? "This check-in link is not valid.");
        setDrive(b as Drive);
      })
      .catch((e: Error) => setError(e.message));
  }, [token]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/interviews/checkin/${token}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token_number: Number(num), phone_last4: last4 }),
      });
      const b = await r.json();
      if (!r.ok) throw new Error(b.error ?? "Please try again.");
      setResult(b);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col px-4 py-8">
      <p className="text-sm font-semibold text-primary-text">Magnet</p>
      <h1 className="mt-3 font-display text-2xl font-semibold">
        {drive ? drive.name : "Check in"}
      </h1>
      {drive?.location && <p className="text-sm text-muted-foreground">{drive.location}</p>}
      <div aria-live="polite">
        {error && (
          <p
            role="alert"
            className="mt-4 rounded-lg border border-destructive/40 bg-card p-3 text-sm text-destructive"
          >
            {error}
          </p>
        )}
      </div>
      {result ? (
        <section className="mt-6 rounded-xl border bg-card p-5" data-testid="checkin-done">
          <h2 className="font-display text-lg font-semibold">You are checked in, {result.name}</h2>
          <p className="mt-2">
            Your token is <strong>{result.token}</strong>.
          </p>
          <p className="mt-1 text-sm">
            {result.message} Please stay nearby. We will call your number.
          </p>
        </section>
      ) : (
        drive && (
          <form onSubmit={submit} className="mt-6 flex flex-col gap-4">
            <label className="flex flex-col gap-1 text-sm font-semibold">
              Your token number
              <input
                inputMode="numeric"
                required
                value={num}
                onChange={(e) => setNum(e.target.value.replace(/\D/g, "").slice(0, 5))}
                className="h-12 rounded-lg border border-input bg-card px-3 text-lg"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm font-semibold">
              Last 4 digits of your phone
              <input
                inputMode="numeric"
                required
                pattern="\d{4}"
                value={last4}
                onChange={(e) => setLast4(e.target.value.replace(/\D/g, "").slice(0, 4))}
                className="h-12 rounded-lg border border-input bg-card px-3 text-lg"
              />
            </label>
            <Button size="lg" disabled={busy || !num || last4.length !== 4}>
              {busy ? "Checking..." : "Check me in"}
            </Button>
          </form>
        )
      )}
    </main>
  );
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The page behind the Teams Approve / Reject buttons. Showing it changes nothing; the person must be signed in and press the button. */
import { useEffect, useState } from "react";
import { PublicShell } from "@/components/portal/PublicShell";
import { Button } from "@/components/ui/button";

export function DecisionPage({ token }: { token: string }) {
  const [info, setInfo] = useState<any>(null);
  const [comment, setComment] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    fetch(`/api/decide/${encodeURIComponent(token)}`, { credentials: "same-origin" })
      .then((r) => r.json())
      .then(setInfo)
      .catch(() => setError("We could not open this link."));
  }, [token]);
  const go = async () => {
    setBusy(true);
    setError(null);
    const r = await fetch(`/api/decide/${encodeURIComponent(token)}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ comment }),
    });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (r.ok) setResult(`Done. The offer was ${j.decided}.`);
    else setError(j.error ?? "That did not work.");
  };
  const gone: Record<string, string> = {
    used: "This link was already used.",
    expired: "This link has expired. Open the offer in Magnet to decide.",
    closed: "This decision is already made.",
    not_found: "This link is not valid.",
  };
  return (
    <PublicShell title="Offer approval">
      {!info && !error && <p role="status">Loading...</p>}
      {result && (
        <p className="text-lg font-semibold" role="status">
          {result}
        </p>
      )}
      {info && !result && gone[info.state] && <p className="text-lg">{gone[info.state]}</p>}
      {info?.state === "valid" && !result && (
        <div className="surface-card space-y-4 p-5">
          <h1 className="text-xl font-bold">
            {info.action === "approve" ? "Approve this offer" : "Send this offer back"}
          </h1>
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted-foreground">Offer</dt>
              <dd className="font-semibold">{info.offer.code}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Step</dt>
              <dd>{info.offer.step}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Role</dt>
              <dd>{info.offer.role}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Job</dt>
              <dd>{info.offer.job_title}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Joining date</dt>
              <dd>{info.offer.joining_date ?? "Not set"}</dd>
            </div>
          </dl>
          <p className="text-sm text-muted-foreground">
            Pay is not shown on this page. Open the offer in Magnet to read it.
          </p>
          {!info.signed_in && (
            <p className="rounded-lg bg-warning/15 p-3 text-sm">
              Please{" "}
              <a className="underline" href={`/auth?next=${encodeURIComponent(`/d/${token}`)}`}>
                sign in to Magnet
              </a>{" "}
              and then open this link again.
            </p>
          )}
          {info.signed_in && !info.can_decide && (
            <p className="rounded-lg bg-warning/15 p-3 text-sm">Your role cannot approve offers.</p>
          )}
          {info.signed_in && info.can_decide && (
            <>
              <label className="block text-sm">
                <span className="mb-1 block font-semibold">
                  {info.action === "reject" ? "Why? (required)" : "A note (optional)"}
                </span>
                <textarea
                  className="h-20 w-full rounded-lg border border-input bg-card p-2"
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                />
              </label>
              <Button
                variant={info.action === "reject" ? "pole" : "default"}
                disabled={busy || (info.action === "reject" && !comment.trim())}
                onClick={go}
              >
                {info.action === "approve" ? "Approve" : "Send back"}
              </Button>
            </>
          )}
          <p className="text-xs text-muted-foreground">
            This link works once. It does nothing until you press the button.
          </p>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-4 text-sm text-pole-text">
          {error}
        </p>
      )}
    </PublicShell>
  );
}

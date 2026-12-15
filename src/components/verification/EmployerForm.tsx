/* eslint-disable @typescript-eslint/no-explicit-any */
/** The page a past employer's HR opens from the email. One short form, answered once. */
import { useEffect, useState } from "react";
import { PublicShell } from "@/components/portal/PublicShell";
import { Button } from "@/components/ui/button";

const cls = "h-10 w-full rounded-lg border border-input bg-card px-3 text-sm";

export function EmployerForm({ token }: { token: string }) {
  const [info, setInfo] = useState<any>(null);
  const [gone, setGone] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState<any>({
    confirms: "yes",
    title: "",
    from: "",
    to: "",
    reason_for_leaving: "",
    rehire: "",
    note: "",
    replier_name: "",
    replier_title: "",
  });
  useEffect(() => {
    fetch(`/api/verify/${encodeURIComponent(token)}`)
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) setGone(j.error ?? "This link is not valid any more.");
        else {
          setInfo(j);
          setF((x: any) => ({
            ...x,
            title: j.claim?.title ?? "",
            from: j.claim?.from ?? "",
            to: j.claim?.to ?? "",
          }));
        }
      })
      .catch(() => setGone("We could not open this link."));
  }, [token]);
  const submit = async () => {
    setError(null);
    const body: any = {};
    for (const [k, v] of Object.entries(f)) if (v !== "") body[k] = v;
    const r = await fetch(`/api/verify/${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if (r.ok) setDone(true);
    else setError(j.error ?? "That did not work. Please check your answers.");
  };
  return (
    <PublicShell title="Employment check">
      {gone && <p className="text-lg">{gone}</p>}
      {done && (
        <p className="text-lg font-semibold" role="status">
          Thank you. Your answer was saved.
        </p>
      )}
      {info && !done && (
        <form
          className="surface-card space-y-4 p-5"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <h1 className="text-xl font-bold">Please confirm an employment</h1>
          <p className="text-sm">
            <b>{info.candidate_name}</b> says they worked at <b>{info.employer_name}</b>
            {info.claim?.title ? ` as ${info.claim.title}` : ""}
            {info.claim?.from ? ` from ${info.claim.from}` : ""}
            {info.claim?.to ? ` to ${info.claim.to}` : ""}. They agreed that we may check this with
            you.
          </p>
          <label className="block text-sm">
            <span className="mb-1 block font-semibold">Can you confirm it?</span>
            <select
              className={cls}
              value={f.confirms}
              onChange={(e) => setF({ ...f, confirms: e.target.value })}
            >
              <option value="yes">Yes, this is right</option>
              <option value="partly">Partly: some details differ</option>
              <option value="no">No, I cannot confirm it</option>
            </select>
          </label>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block text-sm">
              <span className="mb-1 block font-semibold">Job title</span>
              <input
                className={cls}
                value={f.title}
                onChange={(e) => setF({ ...f, title: e.target.value })}
              />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-semibold">From (yyyy-mm)</span>
              <input
                className={cls}
                value={f.from}
                onChange={(e) => setF({ ...f, from: e.target.value })}
              />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-semibold">To (yyyy-mm)</span>
              <input
                className={cls}
                value={f.to}
                onChange={(e) => setF({ ...f, to: e.target.value })}
              />
            </label>
          </div>
          <label className="block text-sm">
            <span className="mb-1 block font-semibold">Reason for leaving (optional)</span>
            <input
              className={cls}
              value={f.reason_for_leaving}
              onChange={(e) => setF({ ...f, reason_for_leaving: e.target.value })}
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-semibold">Would you rehire them? (optional)</span>
            <select
              className={cls}
              value={f.rehire}
              onChange={(e) => setF({ ...f, rehire: e.target.value })}
            >
              <option value="">Prefer not to say</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
              <option value="unsure">Not sure</option>
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-semibold">
              Anything else we should know (optional)
            </span>
            <textarea
              className="h-20 w-full rounded-lg border border-input bg-card p-2"
              value={f.note}
              onChange={(e) => setF({ ...f, note: e.target.value })}
            />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm">
              <span className="mb-1 block font-semibold">Your name</span>
              <input
                className={cls}
                value={f.replier_name}
                onChange={(e) => setF({ ...f, replier_name: e.target.value })}
              />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-semibold">Your job title</span>
              <input
                className={cls}
                value={f.replier_title}
                onChange={(e) => setF({ ...f, replier_title: e.target.value })}
              />
            </label>
          </div>
          {error && (
            <p role="alert" className="text-sm text-pole-text">
              {error}
            </p>
          )}
          <Button type="submit">Send my answer</Button>
          <p className="text-xs text-muted-foreground">
            You can answer once. We use your answer only for this application.
          </p>
        </form>
      )}
    </PublicShell>
  );
}

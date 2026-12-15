import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Field, Select, fieldCls } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { Button } from "@/components/ui/button";
import { app } from "@/lib/app-api";
import { LINK_CHANNELS } from "@/lib/careers";

interface Stats {
  public: boolean;
  public_url: string;
  totals: { views: number; clicks: number; applies: number };
  by_source: { source: string; name: string; views: number; clicks: number; applies: number }[];
  links: {
    id: string;
    code: string;
    channel: string;
    campaign: string | null;
    clicks: number;
    applies: number;
    url: string;
  }[];
  apply_emails: { channel: string; address: string }[];
}
interface Made {
  url: string;
  apply_email: string;
  qr_svg: string;
  channel: string;
}

const copy = async (t: string) => {
  try {
    await navigator.clipboard.writeText(t);
    toast("Copied");
  } catch {
    toast("Copy did not work. Select the text and copy it by hand.", "error");
  }
};

/** Per-job sources: views, clicks and applies by channel, a link builder with QR code and the unique apply e-mail per channel. */
export function SourcesTab({ jobId, canEdit }: { jobId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["job-sources", jobId],
    queryFn: () => app<Stats>(`/jobs/${jobId}/sources`),
  });
  const [channel, setChannel] = useState("linkedin");
  const [campaign, setCampaign] = useState("");
  const [made, setMade] = useState<Made | null>(null);
  const build = useMutation({
    mutationFn: () =>
      app<Made>(`/jobs/${jobId}/links`, {
        method: "POST",
        body: { channel, campaign: campaign.trim() || undefined, dry_run: false },
      }),
    onSuccess: (d) => {
      setMade(d);
      void qc.invalidateQueries({ queryKey: ["job-sources", jobId] });
    },
    onError: toastError,
  });
  if (q.isPending) return <p className="text-sm text-muted-foreground">Loading...</p>;
  if (q.isError)
    return (
      <p role="alert" className="text-sm text-destructive">
        Could not load the sources.
      </p>
    );
  const s = q.data;
  return (
    <div className="grid gap-6">
      {!s.public && (
        <p className="rounded-xl bg-warning/15 px-4 py-3 text-sm" role="note">
          This job is not on the public careers site yet (it needs to be open with an approved
          description). Links will work once it is.
        </p>
      )}
      <section aria-label="Totals" className="grid grid-cols-3 gap-3 text-center">
        {(["views", "clicks", "applies"] as const).map((k) => (
          <div key={k} className="rounded-xl border p-3">
            <div className="text-2xl font-bold">{s.totals[k]}</div>
            <div className="text-xs capitalize text-muted-foreground">{k}</div>
          </div>
        ))}
      </section>
      <section aria-label="By channel">
        <h3 className="mb-2 text-sm font-semibold">Where people come from</h3>
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="p-2">Channel</th>
                <th className="p-2">Views</th>
                <th className="p-2">Clicks</th>
                <th className="p-2">Applies</th>
              </tr>
            </thead>
            <tbody>
              {s.by_source.map((r) => (
                <tr key={r.source} className="border-t">
                  <td className="p-2">{r.name}</td>
                  <td className="p-2">{r.views}</td>
                  <td className="p-2">{r.clicks}</td>
                  <td className="p-2">{r.applies}</td>
                </tr>
              ))}
              {s.by_source.length === 0 && (
                <tr>
                  <td className="p-3 text-muted-foreground" colSpan={4}>
                    Nothing yet. Share a tracked link below.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      {canEdit && (
        <section aria-label="Link builder" className="rounded-xl border p-4">
          <h3 className="mb-3 text-sm font-semibold">Link builder</h3>
          <form
            className="grid gap-3 sm:grid-cols-3"
            onSubmit={(e) => (e.preventDefault(), build.mutate())}
          >
            <Field label="Channel">
              <Select value={channel} onChange={(e) => setChannel(e.target.value)}>
                {LINK_CHANNELS.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Campaign (optional)" hint="Letters, numbers, dots, dashes.">
              <input
                className={fieldCls}
                value={campaign}
                onChange={(e) => setCampaign(e.target.value)}
                maxLength={60}
                pattern="[a-zA-Z0-9][a-zA-Z0-9._-]{0,59}"
                placeholder="oct-drive"
              />
            </Field>
            <div className="flex items-end">
              <Button type="submit" disabled={build.isPending}>
                Make link
              </Button>
            </div>
          </form>
          {made && (
            <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto]">
              <div className="grid gap-2 text-sm">
                <div>
                  <div className="text-xs font-semibold">Tracked link</div>
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="break-all rounded bg-muted px-2 py-1">{made.url}</code>
                    <Button size="sm" variant="outline" onClick={() => copy(made.url)}>
                      Copy link
                    </Button>
                  </div>
                </div>
                <div>
                  <div className="text-xs font-semibold">
                    Apply by email (parsed later, when the mailbox is connected)
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="break-all rounded bg-muted px-2 py-1">{made.apply_email}</code>
                    <Button size="sm" variant="outline" onClick={() => copy(made.apply_email)}>
                      Copy address
                    </Button>
                  </div>
                </div>
              </div>
              <div
                role="img"
                aria-label={`QR code for ${made.url}`}
                className="h-40 w-40 rounded bg-white p-1"
                dangerouslySetInnerHTML={{ __html: made.qr_svg }}
              />
            </div>
          )}
        </section>
      )}
      <section aria-label="Links">
        <h3 className="mb-2 text-sm font-semibold">Tracked links</h3>
        <ul className="divide-y rounded-xl border text-sm">
          {s.links.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
              <span>
                <strong>{l.channel}</strong>
                {l.campaign ? ` / ${l.campaign}` : ""}{" "}
                <span className="text-muted-foreground">
                  {l.clicks} clicks, {l.applies} applies
                </span>
              </span>
              <Button size="sm" variant="outline" onClick={() => copy(l.url)}>
                Copy link
              </Button>
            </li>
          ))}
          {s.links.length === 0 && (
            <li className="px-4 py-2 text-muted-foreground">No links yet.</li>
          )}
        </ul>
        {s.apply_emails.length > 0 && (
          <p className="mt-2 text-xs text-muted-foreground">
            Apply e-mail addresses: {s.apply_emails.map((a) => a.address).join(", ")}
          </p>
        )}
      </section>
    </div>
  );
}

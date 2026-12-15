/* eslint-disable @typescript-eslint/no-explicit-any */
/** Invite people to a test (bulk, by email, WhatsApp or a link), see who has the link, resend and cancel. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import { useState } from "react";
import { Field, Select, when } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { app, appPage, qs } from "@/lib/app-api";

const STATUS: Record<string, "default" | "muted" | "success" | "warning" | "pole"> = {
  sent: "default",
  started: "warning",
  completed: "success",
  expired: "muted",
  revoked: "muted",
};

export function Invites({ assessment, canManage }: { assessment: any; canManage: boolean }) {
  const qc = useQueryClient();
  const id = assessment.id;
  const invites = useQuery({
    queryKey: ["assessments", id, "invites"],
    queryFn: () => app<{ invites: any[] }>(`/assessments/${id}/invites`),
  });
  const apps = useQuery({
    queryKey: ["assessments", id, "apps"],
    enabled: !!assessment.job_id && canManage && assessment.status === "published",
    queryFn: () =>
      appPage<any>(
        `/applications${qs({ job_id: assessment.job_id, status: "active", limit: 100 })}`,
      ),
  });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [channel, setChannel] = useState("email");
  const [extra, setExtra] = useState(0);
  const [days, setDays] = useState("");
  const [links, setLinks] = useState<{ application_id: string; link: string }[]>([]);
  const already = new Set(
    (invites.data?.invites ?? [])
      .filter((i) => ["sent", "started", "completed"].includes(i.status))
      .map((i) => i.application_id),
  );
  const refresh = () => qc.invalidateQueries({ queryKey: ["assessments", id] });
  const send = useMutation({
    mutationFn: (dry: boolean) =>
      app<any>(`/assessments/${id}/invites`, {
        method: "POST",
        body: {
          application_ids: [...picked],
          channel,
          extra_time_pct: extra,
          expires_in_days: days ? Number(days) : undefined,
          dry_run: dry,
        },
      }),
    onSuccess: (r, dry) => {
      if (dry) {
        toast(
          `${r.would_invite ?? r.invited ?? 0} would be invited${r.skipped?.length ? `, ${r.skipped.length} skipped (${r.skipped[0].reason})` : ""}`,
        );
        return;
      }
      toast(`${r.invited} invited${r.skipped?.length ? `, ${r.skipped.length} skipped` : ""}`);
      setLinks((r.invites ?? []).filter((x: any) => x.link));
      setPicked(new Set());
      void refresh();
    },
    onError: toastError,
  });
  const act = useMutation({
    mutationFn: (v: { id: string; what: "revoke" | "resend" }) =>
      app(`/assessment-invites/${v.id}/${v.what}`, { method: "POST", body: {} }),
    onSuccess: () => (toast("Done"), refresh()),
    onError: toastError,
  });
  const people: any[] = (apps.data?.data ?? []).filter((a) => !already.has(a.id));
  return (
    <div className="space-y-6">
      {canManage && (
        <section className="surface-card space-y-3 p-5" aria-label="Send invites">
          <h2 className="text-base">Invite people</h2>
          {assessment.status !== "published" ? (
            <p className="text-sm text-muted-foreground">
              Publish the test first. Draft tests cannot be sent.
            </p>
          ) : !assessment.job_id ? (
            <p className="text-sm text-muted-foreground">
              Connect the test to a job to choose from its applicants.
            </p>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Send by">
                  <Select value={channel} onChange={(e) => setChannel(e.target.value)}>
                    <option value="email">Email</option>
                    <option value="whatsapp">WhatsApp</option>
                    <option value="link">Just give me the links</option>
                  </Select>
                </Field>
                <Field label="Extra time (accessibility, percent)">
                  <Input
                    type="number"
                    min={0}
                    max={300}
                    value={extra}
                    onChange={(e) => setExtra(Number(e.target.value))}
                  />
                </Field>
                <Field label="Link valid for (days)">
                  <Input
                    type="number"
                    min={1}
                    max={60}
                    placeholder={
                      assessment.mode === "take_home" ? String(assessment.take_home_days) : "7"
                    }
                    value={days}
                    onChange={(e) => setDays(e.target.value)}
                  />
                </Field>
              </div>
              {apps.isPending ? (
                <p className="text-sm">Loading applicants...</p>
              ) : people.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Everyone active on this job already has an invite.
                </p>
              ) : (
                <>
                  <div className="flex items-center gap-3 text-sm">
                    <button
                      type="button"
                      className="underline"
                      onClick={() => setPicked(new Set(people.map((p) => p.id)))}
                    >
                      Select all {people.length}
                    </button>
                    <button
                      type="button"
                      className="underline"
                      onClick={() => setPicked(new Set())}
                    >
                      Clear
                    </button>
                    <span className="text-muted-foreground">{picked.size} selected</span>
                  </div>
                  <ul className="max-h-72 divide-y divide-border overflow-auto rounded-lg border border-border">
                    {people.map((p) => (
                      <li key={p.id}>
                        <label className="flex cursor-pointer items-center gap-3 p-2 text-sm">
                          <input
                            type="checkbox"
                            className="size-4"
                            checked={picked.has(p.id)}
                            onChange={(e) => {
                              const n = new Set(picked);
                              if (e.target.checked) n.add(p.id);
                              else n.delete(p.id);
                              setPicked(n);
                            }}
                          />
                          <span className="font-semibold">{p.full_name}</span>
                          <span className="text-muted-foreground">{p.current_title ?? ""}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!picked.size || send.isPending}
                  onClick={() => send.mutate(true)}
                >
                  Check who would get it
                </Button>
                <Button
                  size="sm"
                  disabled={!picked.size || send.isPending}
                  onClick={() => send.mutate(false)}
                >
                  {send.isPending ? "Sending..." : `Send to ${picked.size}`}
                </Button>
              </div>
              {links.length > 0 && (
                <div role="status" className="rounded-lg bg-muted p-3 text-sm">
                  <p className="font-semibold">Links (each works for one person only)</p>
                  <ul className="mt-1 space-y-1">
                    {links.map((l) => (
                      <li key={l.link} className="flex items-center gap-2">
                        <code className="min-w-0 flex-1 truncate">{l.link}</code>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label="Copy link"
                          onClick={() =>
                            navigator.clipboard.writeText(l.link).then(() => toast("Copied"))
                          }
                        >
                          <Copy />
                        </Button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </section>
      )}
      <section aria-label="Invites sent" className="space-y-2">
        <h2 className="text-base">Invites sent</h2>
        {invites.data?.invites.length === 0 && (
          <p className="text-sm text-muted-foreground">Nobody has been invited yet.</p>
        )}
        <ul className="divide-y divide-border rounded-xl border border-border bg-card">
          {(invites.data?.invites ?? []).map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
              <span className="min-w-40 flex-1 font-semibold">{i.candidate}</span>
              <Badge variant={STATUS[i.status] ?? "muted"}>{i.status}</Badge>
              <span className="text-xs text-muted-foreground">
                via {i.channel} · until {when(i.expires_at)}
              </span>
              {i.extra_time_pct > 0 && <Badge variant="muted">+{i.extra_time_pct}% time</Badge>}
              {i.percent != null && (
                <Badge variant={i.passed ? "success" : "muted"}>{Math.round(i.percent)}%</Badge>
              )}
              {canManage && ["sent", "started"].includes(i.status) && (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => act.mutate({ id: i.id, what: "resend" })}
                  >
                    Send again
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => act.mutate({ id: i.id, what: "revoke" })}
                  >
                    Cancel
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

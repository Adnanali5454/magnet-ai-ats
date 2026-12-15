/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Megaphone, Plus, Send } from "lucide-react";
import { useState } from "react";
import { Field, Select, fieldCls } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { EmptyState } from "@/components/shell/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { app, qs } from "@/lib/app-api";
import { CHANNEL_LABEL } from "@/lib/comms";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { when } from "@/components/ats/ui";

const BLOCK_TEXT: Record<string, string> = {
  opted_out: "opted out",
  no_consent: "have not agreed to this channel",
  no_contact: "have no address for it",
  do_not_contact: "are marked do not contact",
};
const TONE: Record<string, "default" | "muted" | "success" | "warning" | "pole"> = {
  previewed: "warning",
  sending: "default",
  done: "success",
  cancelled: "muted",
  confirmed: "default",
  draft: "muted",
};

export function BulkPane() {
  const { data: session } = useSession();
  const canManage = can(session?.user.roles ?? [], "comms.manage");
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["comms", "bulk"],
    queryFn: () => app<{ bulk_sends: any[] }>("/comms/bulk"),
    refetchInterval: 15_000,
  });
  return (
    <div>
      <div className="mb-4 flex justify-end">
        {canManage && (
          <Button onClick={() => setCreating(true)}>
            <Plus /> New bulk send
          </Button>
        )}
      </div>
      {q.isPending ? (
        <Skeleton className="h-40" />
      ) : q.isError ? (
        <p role="alert" className="text-sm text-pole-text">
          {(q.error as Error).message}
        </p>
      ) : !q.data.bulk_sends.length ? (
        <EmptyState
          icon={Megaphone}
          title="No bulk sends yet"
          feature="inbox"
          description="Message many people at once, safely: you see exactly who gets it and who is left out before anything goes."
          bullets={[
            "Preview with reasons for everyone left out",
            "A test send to yourself",
            "A person confirms, with the preview they saw",
          ]}
        />
      ) : (
        <ul className="space-y-2">
          {q.data.bulk_sends.map((b: any) => (
            <li key={b.id}>
              <button
                onClick={() => setOpen(b.id)}
                className="surface-card flex w-full flex-wrap items-center justify-between gap-2 p-4 text-left hover:bg-muted/50"
              >
                <span>
                  <span className="font-semibold">{b.name}</span>
                  <span className="ml-2 text-xs text-muted-foreground">
                    {CHANNEL_LABEL[b.channel]} · {b.preview?.will_send ?? 0} people ·{" "}
                    {when(b.created_at)}
                  </span>
                </span>
                <Badge variant={TONE[b.status] ?? "muted"}>{b.status}</Badge>
              </button>
            </li>
          ))}
        </ul>
      )}
      {creating && (
        <NewBulk
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            setOpen(id);
          }}
        />
      )}
      {open && <Detail id={open} canManage={canManage} onClose={() => setOpen(null)} />}
    </div>
  );
}

function NewBulk({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const qc = useQueryClient();
  const [v, setV] = useState({
    name: "",
    channel: "whatsapp",
    template_id: "",
    job_id: "",
    application_status: "active",
    pool_id: "",
  });
  const templates = useQuery({
    queryKey: ["comms", "templates", v.channel, "approved"],
    queryFn: () =>
      app<{ templates: any[] }>(
        `/comms/templates${qs({ channel: v.channel, status: "approved" })}`,
      ),
  });
  const jobs = useQuery({
    queryKey: ["jobs", "open"],
    queryFn: () => app<any[]>("/jobs?status=open"),
  });
  const pools = useQuery({ queryKey: ["pools"], queryFn: () => app<any[]>("/pools") });
  const create = useMutation({
    mutationFn: () =>
      app<any>("/comms/bulk", {
        method: "POST",
        body: {
          name: v.name,
          channel: v.channel,
          template_id: v.template_id,
          audience: {
            ...(v.job_id ? { job_id: v.job_id, application_status: v.application_status } : {}),
            ...(v.pool_id ? { pool_id: v.pool_id } : {}),
          },
        },
      }),
    onSuccess: (b) => {
      void qc.invalidateQueries({ queryKey: ["comms", "bulk"] });
      onCreated(b.id);
    },
    onError: toastError,
  });
  const ok = v.name.trim().length >= 2 && v.template_id && (v.job_id || v.pool_id);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogTitle>New bulk send</DialogTitle>
        <DialogDescription>
          Choose who and what. Nothing is sent until you look at the preview and confirm.
        </DialogDescription>
        <div className="mt-3 space-y-3">
          <Field label="Name">
            <input
              className={fieldCls}
              value={v.name}
              onChange={(e) => setV({ ...v, name: e.target.value })}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Channel">
              <Select
                value={v.channel}
                onChange={(e) => setV({ ...v, channel: e.target.value, template_id: "" })}
              >
                {["email", "whatsapp", "sms"].map((c) => (
                  <option key={c} value={c}>
                    {CHANNEL_LABEL[c]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Approved template">
              <Select
                value={v.template_id}
                onChange={(e) => setV({ ...v, template_id: e.target.value })}
              >
                <option value="">Choose</option>
                {(templates.data?.templates ?? []).map((t: any) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.language})
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Applicants of a job">
              <Select value={v.job_id} onChange={(e) => setV({ ...v, job_id: e.target.value })}>
                <option value="">Not by job</option>
                {(jobs.data ?? []).map((j: any) => (
                  <option key={j.id} value={j.id}>
                    {j.title}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Whose application is">
              <Select
                value={v.application_status}
                disabled={!v.job_id}
                onChange={(e) => setV({ ...v, application_status: e.target.value })}
              >
                {["active", "rejected", "withdrawn", "hired"].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Or people in a talent pool">
            <Select value={v.pool_id} onChange={(e) => setV({ ...v, pool_id: e.target.value })}>
              <option value="">Not by pool</option>
              {(pools.data ?? []).map((p: any) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!ok || create.isPending} onClick={() => create.mutate()}>
            Preview the audience
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Detail({
  id,
  canManage,
  onClose,
}: {
  id: string;
  canManage: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["comms", "bulk", id],
    queryFn: () => app<any>(`/comms/bulk/${id}`),
    refetchInterval: 8_000,
  });
  const [sure, setSure] = useState(false);
  const [yes, setYes] = useState(false);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["comms", "bulk"] });
  };
  const act = useMutation({
    mutationFn: (p: { path: string; body?: any }) =>
      app<any>(`/comms/bulk/${id}/${p.path}`, { method: "POST", body: p.body ?? {} }),
    onSuccess: (r, p) => {
      if (p.path === "confirm") toast(`Queued ${r.queued} messages.`);
      else if (p.path === "test") toast(`Test sent to ${r.to}`);
      else toast("Done");
      setSure(false);
      refresh();
    },
    onError: toastError,
  });
  const b = q.data;
  const p = b?.preview;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogTitle>{b?.name ?? "Bulk send"}</DialogTitle>
        <DialogDescription>
          {b ? `${CHANNEL_LABEL[b.channel]} · ${b.status}` : "Loading"}
        </DialogDescription>
        {!b ? (
          <Skeleton className="mt-3 h-40" />
        ) : (
          <div className="mt-3 space-y-3 text-sm">
            <p className="text-base">
              <strong>{p.will_send}</strong> of {p.audience_size} people would get this.
            </p>
            {p.blocked.total > 0 && (
              <ul className="rounded-md bg-muted/50 p-3">
                {Object.entries(p.blocked)
                  .filter(([k, n]) => k !== "total" && (n as number) > 0)
                  .map(([k, n]) => (
                    <li key={k}>
                      {n as number} {BLOCK_TEXT[k] ?? k}
                    </li>
                  ))}
              </ul>
            )}
            {p.sample.length > 0 && (
              <p className="text-xs text-muted-foreground">
                For example: {p.sample.map((s: any) => `${s.name} (${s.to})`).join(", ")}
              </p>
            )}
            <div className="rounded-md border p-3">
              <p className="mb-1 text-xs font-semibold text-muted-foreground">How it looks</p>
              <p className="whitespace-pre-wrap">{p.example_message.body}</p>
              {p.example_message.missing_values.length > 0 && (
                <p className="mt-1 text-xs text-pole-text">
                  Missing values: {p.example_message.missing_values.join(", ")}
                </p>
              )}
            </div>
            <p>
              Estimated cost: <strong>₹{b.estimate.total}</strong>{" "}
              <span className="text-xs text-muted-foreground">
                (₹{b.estimate.per_message} each). {b.estimate.note}
              </span>
            </p>
            <p className="text-xs text-muted-foreground">
              First message goes out at {when(p.first_send_at)} (quiet hours apply).
            </p>
            {p.needs_admin && (
              <p className="text-xs text-warning-text">
                More than the usual limit: a Magnet Admin must confirm.
              </p>
            )}
            {Object.keys(b.progress ?? {}).length > 0 && (
              <p>
                Progress:{" "}
                {Object.entries(b.progress)
                  .map(([k, n]) => `${n} ${k}`)
                  .join(", ")}
              </p>
            )}
            {canManage && b.status === "previewed" && (
              <div className="flex flex-wrap gap-2 pt-1">
                <Button variant="outline" size="sm" onClick={() => act.mutate({ path: "preview" })}>
                  Look again
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const to =
                      b.channel === "email"
                        ? undefined
                        : window.prompt("Send the test to which number?") || undefined;
                    if (b.channel === "email" || to) act.mutate({ path: "test", body: { to } });
                  }}
                >
                  Send a test to me
                </Button>
                <Button
                  size="sm"
                  className="ml-auto"
                  disabled={p.will_send === 0}
                  onClick={() => setSure(true)}
                >
                  <Send /> Confirm and send
                </Button>
              </div>
            )}
            {canManage && ["sending", "previewed"].includes(b.status) && (
              <Button variant="ghost" size="sm" onClick={() => act.mutate({ path: "cancel" })}>
                Cancel this bulk send
              </Button>
            )}
          </div>
        )}
        <Dialog open={sure} onOpenChange={setSure}>
          <DialogContent>
            <DialogTitle>Send to {p?.will_send} people?</DialogTitle>
            <DialogDescription>
              This sends exactly the audience in the preview. Opt-outs are checked again for every
              message.
            </DialogDescription>
            <label className="mt-3 flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={yes}
                onChange={(e) => setYes(e.target.checked)}
              />
              I have read the preview and the message, and I want to send it.
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="outline" onClick={() => setSure(false)}>
                Not yet
              </Button>
              <Button
                disabled={!yes || act.isPending}
                onClick={() =>
                  act.mutate({
                    path: "confirm",
                    body: { preview_hash: b.preview_hash, confirm: true },
                  })
                }
              >
                Yes, send
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </DialogContent>
    </Dialog>
  );
}

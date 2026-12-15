import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Field, Select, fieldCls } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { app, appPage } from "@/lib/app-api";
import { StatusChip, type Any } from "./shared";

const CHANNELS = [
  ["mailbox", "Jobs mailbox"],
  ["meta", "Meta Lead Ads"],
  ["whatsapp", "WhatsApp CVs"],
  ["linkedin", "LinkedIn"],
] as const;

export default function Channels({ canManage }: { canManage: boolean }) {
  const [ch, setCh] = useState<(typeof CHANNELS)[number][0]>("mailbox");
  return (
    <div>
      <div role="tablist" aria-label="Channel" className="mb-4 flex gap-1 overflow-x-auto">
        {CHANNELS.map(([k, label]) => (
          <button
            key={k}
            role="tab"
            aria-selected={ch === k}
            onClick={() => setCh(k)}
            className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-semibold ${ch === k ? "bg-accent" : "text-muted-foreground hover:text-foreground"}`}
          >
            {label}
          </button>
        ))}
      </div>
      {ch === "mailbox" && <Mailbox canManage={canManage} />}
      {ch === "meta" && <Meta canManage={canManage} />}
      {ch === "whatsapp" && <Whatsapp canManage={canManage} />}
      {ch === "linkedin" && <Linkedin />}
    </div>
  );
}

function useChannel(channel: string) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["capture", "channel", channel],
    queryFn: () => app<Any>(`/capture/channels/${channel}`),
  });
  const save = useMutation({
    mutationFn: (config: Any) =>
      app<Any>(`/capture/channels/${channel}`, { method: "PUT", body: { config } }),
    onSuccess: () => {
      toast("Saved");
      void qc.invalidateQueries({ queryKey: ["capture"] });
    },
    onError: toastError,
  });
  return { q, save };
}

function Mailbox({ canManage }: { canManage: boolean }) {
  const { q, save } = useChannel("mailbox");
  const [v, setV] = useState<Any>({});
  useEffect(() => {
    if (q.data) setV(q.data.config);
  }, [q.data]);
  const poll = useMutation({
    mutationFn: (dry: boolean) =>
      app<Any>("/capture/mailbox/poll", { method: "POST", body: { dry_run: dry } }),
    onSuccess: (r) => toast(r.dry_run ? r.would : `Found ${r.recorded} new message(s)`),
    onError: toastError,
  });
  if (q.isPending) return <Skeleton className="h-40 w-full" />;
  const s = q.data.setup;
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <form
        className="surface-card space-y-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(v);
        }}
      >
        <Field label="Mail provider">
          <Select
            disabled={!canManage}
            value={v.provider ?? "microsoft"}
            onChange={(e) => setV({ ...v, provider: e.target.value })}
          >
            <option value="microsoft">Microsoft 365</option>
            <option value="google">Gmail (Google Workspace)</option>
          </Select>
        </Field>
        <Field
          label="Jobs mailbox"
          hint="For example jobs@example.com. Microsoft 365 can also use the shared mailbox set in its connector."
        >
          <input
            disabled={!canManage}
            className={fieldCls}
            value={v.mailbox ?? ""}
            onChange={(e) => setV({ ...v, mailbox: e.target.value || undefined })}
          />
        </Field>
        <Field
          label="Per-job address domain"
          hint={`Mail to jobs+JOB-0007@domain files under that job. Careers site default: ${q.data.defaults.alias_domain}`}
        >
          <input
            disabled={!canManage}
            className={fieldCls}
            value={v.aliasDomain ?? ""}
            onChange={(e) => setV({ ...v, aliasDomain: e.target.value || undefined })}
          />
        </Field>
        <Field
          label="Staff domains"
          hint="Colleagues from these domains can forward CVs. Separate with commas."
        >
          <input
            disabled={!canManage}
            className={fieldCls}
            value={(v.staffDomains ?? []).join(", ")}
            onChange={(e) =>
              setV({
                ...v,
                staffDomains: e.target.value
                  .split(",")
                  .map((x: string) => x.trim())
                  .filter(Boolean),
              })
            }
          />
        </Field>
        <Field label="Most mails an hour from one sender">
          <input
            disabled={!canManage}
            type="number"
            min={1}
            max={100}
            className={fieldCls}
            value={v.maxPerSenderPerHour ?? 5}
            onChange={(e) => setV({ ...v, maxPerSenderPerHour: Number(e.target.value) })}
          />
        </Field>
        {canManage && (
          <Button type="submit" disabled={save.isPending}>
            Save
          </Button>
        )}
      </form>
      <div className="surface-card space-y-2 p-4 text-sm">
        <div className="font-semibold">Status</div>
        <p>
          {s.ready
            ? "Ready."
            : "Not ready: switch on the mail connector in Integrations and set the mailbox."}{" "}
          Last read: {s.last_poll_at ?? "never"}.
        </p>
        <p className="text-xs text-muted-foreground">
          Magnet reads the mailbox every 2 minutes. Push notifications (
          {s.push_enabled ? `on until ${s.push_expires_at}` : "off"}) only make it faster.
        </p>
        {canManage && (
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={poll.isPending}
              onClick={() => poll.mutate(true)}
            >
              Check for new mail
            </Button>
            <Button size="sm" disabled={poll.isPending} onClick={() => poll.mutate(false)}>
              Read now
            </Button>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Auto replies, bounces, newsletters, spam and Magnet's own mail are skipped and listed as
          skipped events. Connect it in{" "}
          <Link
            to="/integrations/$type"
            params={{ type: v.provider === "google" ? "google_workspace" : "microsoft_365" }}
            className="underline"
          >
            Integrations
          </Link>
          .
        </p>
      </div>
    </div>
  );
}

function Meta({ canManage }: { canManage: boolean }) {
  const { q, save } = useChannel("meta");
  const [v, setV] = useState<Any>({ forms: {} });
  useEffect(() => {
    if (q.data) setV(q.data.config);
  }, [q.data]);
  const forms = useQuery({
    queryKey: ["capture", "meta-forms"],
    queryFn: () => app<Any>("/capture/meta/forms"),
    enabled: false,
    retry: false,
  });
  const health = useQuery({
    queryKey: ["capture", "meta-health"],
    queryFn: () => app<Any>("/capture/meta/health"),
    enabled: false,
    retry: false,
  });
  const backfill = useMutation({
    mutationFn: (dry: boolean) =>
      app<Any>("/capture/meta/backfill", { method: "POST", body: { dry_run: dry } }),
    onSuccess: (r) =>
      toast(r.dry_run ? r.would : `${r.recorded} new lead(s), ${r.duplicates} already had`),
    onError: toastError,
  });
  const sub = useMutation({
    mutationFn: () => app<Any>("/capture/meta/subscribe", { method: "POST", body: {} }),
    onSuccess: () => toast("Page subscribed to lead webhooks"),
    onError: toastError,
  });
  if (q.isPending) return <Skeleton className="h-40 w-full" />;
  const s = q.data.setup;
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="surface-card space-y-3 p-4 text-sm">
        <div className="font-semibold">Connect Meta</div>
        <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
          <li>
            Add the page access token, app secret and a verify token in{" "}
            <Link to="/integrations/$type" params={{ type: "meta" }} className="underline">
              Integrations
            </Link>
            .
          </li>
          <li>
            In your Meta app, set the webhook callback to{" "}
            <code className="break-all">{s.callback_url}</code> and subscribe to{" "}
            <code>{s.subscribe_field}</code>.
          </li>
          <li>Subscribe the page below, then map each lead form to a job.</li>
        </ol>
        <p>
          Token {s.token_set ? "set" : "missing"}, app secret {s.app_secret_set ? "set" : "missing"}
          , verify token {s.verify_token_set ? "set" : "missing"}.
        </p>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={sub.isPending}
              onClick={() => sub.mutate()}
            >
              Subscribe page
            </Button>
            <Button size="sm" variant="outline" onClick={() => void health.refetch()}>
              Check health
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={backfill.isPending}
              onClick={() => backfill.mutate(true)}
            >
              Count missed leads
            </Button>
            <Button size="sm" disabled={backfill.isPending} onClick={() => backfill.mutate(false)}>
              Backfill now
            </Button>
          </div>
        )}
        {health.data && (
          <ul className="space-y-1">
            {health.data.checks.map((c: Any) => (
              <li key={c.name}>
                <StatusChip status={c.ok ? "ok" : "warning"} /> {c.name}: {c.note}
              </li>
            ))}
          </ul>
        )}
        {health.error && <p className="text-pole-text">{(health.error as Error).message}</p>}
      </div>
      <div className="surface-card space-y-3 p-4 text-sm">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            disabled={!canManage}
            checked={!!v.adsLive}
            onChange={(e) => setV({ ...v, adsLive: e.target.checked })}
          />{" "}
          My ads are live (alert me if no lead arrives for {v.noLeadAlertHours ?? 24} hours)
        </label>
        <div className="font-semibold">Lead forms</div>
        {canManage && (
          <Button size="sm" variant="outline" onClick={() => void forms.refetch()}>
            Load my forms from Meta
          </Button>
        )}
        {forms.error && <p className="text-pole-text">{(forms.error as Error).message}</p>}
        {(
          forms.data?.forms ??
          Object.keys(v.forms ?? {}).map((id) => ({ id, name: v.forms[id].name ?? id }))
        ).map((f: Any) => (
          <div key={f.id} className="rounded-lg bg-muted p-2">
            <div className="font-semibold">{f.name || f.id}</div>
            <Field label="Job">
              <input
                disabled={!canManage}
                className={fieldCls}
                placeholder="Job id"
                value={v.forms?.[f.id]?.jobId ?? ""}
                onChange={(e) =>
                  setV({
                    ...v,
                    forms: {
                      ...v.forms,
                      [f.id]: {
                        ...(v.forms?.[f.id] ?? { mapping: {} }),
                        name: f.name,
                        jobId: e.target.value || null,
                      },
                    },
                  })
                }
              />
            </Field>
          </div>
        ))}
        {canManage && (
          <Button disabled={save.isPending} onClick={() => save.mutate(v)}>
            Save
          </Button>
        )}
      </div>
    </div>
  );
}

function Whatsapp({ canManage }: { canManage: boolean }) {
  const { q, save } = useChannel("whatsapp");
  const [v, setV] = useState<Any>({});
  useEffect(() => {
    if (q.data) setV(q.data.config);
  }, [q.data]);
  if (q.isPending) return <Skeleton className="h-40 w-full" />;
  const s = q.data.setup;
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <form
        className="surface-card space-y-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(v);
        }}
      >
        <Field label="Careers number (shown in share kits)">
          <input
            disabled={!canManage}
            className={fieldCls}
            value={v.number ?? ""}
            onChange={(e) => setV({ ...v, number: e.target.value || undefined })}
          />
        </Field>
        <Field
          label="Default job id (optional)"
          hint="A message that includes a job code such as JOB-0007 goes to that job."
        >
          <input
            disabled={!canManage}
            className={fieldCls}
            value={v.defaultJobId ?? ""}
            onChange={(e) => setV({ ...v, defaultJobId: e.target.value || null })}
          />
        </Field>
        {canManage && (
          <Button type="submit" disabled={save.isPending}>
            Save
          </Button>
        )}
      </form>
      <div className="surface-card space-y-2 p-4 text-sm">
        <div className="font-semibold">Connect Gupshup</div>
        <p>
          Inbound token {s.inbound_token_set ? "set" : "missing"}. Set the Gupshup callback address
          to:
        </p>
        <code className="block break-all rounded-lg bg-muted p-2">{s.callback_url}</code>
        <p className="text-xs text-muted-foreground">
          A CV sent to the number becomes an application. Text messages get a drafted consent prompt
          that waits for your approval in Drafts. Set up the connector in{" "}
          <Link to="/integrations/$type" params={{ type: "gupshup" }} className="underline">
            Integrations
          </Link>
          .
        </p>
      </div>
    </div>
  );
}

function Linkedin() {
  const st = useQuery({
    queryKey: ["capture", "li"],
    queryFn: () => app<Any>("/capture/linkedin/status"),
  });
  const [jobId, setJobId] = useState("");
  const jobs = useQuery({
    queryKey: ["capture", "jobs"],
    queryFn: () => appPage<Any>("/jobs?status=open"),
  });
  const kit = useMutation({
    mutationFn: () =>
      app<Any>("/capture/linkedin/share-kit", { method: "POST", body: { job_id: jobId } }),
    onError: toastError,
  });
  const jobList: Any[] = jobs.data?.data ?? [];
  const d = st.data;
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="surface-card space-y-2 p-4 text-sm">
        <div className="font-semibold">What LinkedIn lets us do</div>
        {d && (
          <ul className="space-y-1">
            {d.scopes.map((s: Any) => (
              <li key={s.scope}>
                {s.granted ? (
                  <StatusChip status="ok" />
                ) : s.needs_approval ? (
                  <StatusChip status="warning" />
                ) : (
                  <StatusChip status="off" />
                )}{" "}
                {s.feature} {!s.granted && s.needs_approval ? "(waiting for LinkedIn access)" : ""}
              </li>
            ))}
          </ul>
        )}
        {d && <p className="text-xs text-muted-foreground">{d.comment_capture.note}</p>}
        <p className="text-xs text-muted-foreground">
          Magnet never scrapes LinkedIn. Comments on a personal post: copy them and use Paste,
          choosing LinkedIn comments.
        </p>
      </div>
      <div className="surface-card space-y-3 p-4 text-sm">
        <div className="font-semibold">Share a job</div>
        <Select value={jobId} onChange={(e) => setJobId(e.target.value)}>
          <option value="">Choose an open job</option>
          {jobList.map((j) => (
            <option key={j.id} value={j.id}>
              {j.title}
            </option>
          ))}
        </Select>
        <Button disabled={!jobId || kit.isPending} onClick={() => kit.mutate()}>
          Prepare the share kit
        </Button>
        {kit.data && (
          <div className="space-y-2">
            <textarea readOnly className={`${fieldCls} h-40 py-2`} value={kit.data.text.long} />
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  void navigator.clipboard?.writeText(kit.data.text.long);
                  toast("Copied");
                }}
              >
                Copy text
              </Button>
              <Button size="sm" asChild>
                <a href={kit.data.share_window_url} target="_blank" rel="noreferrer">
                  Open LinkedIn share window
                </a>
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Tracked link: {kit.data.link.url}. Or email {kit.data.link.apply_email}.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

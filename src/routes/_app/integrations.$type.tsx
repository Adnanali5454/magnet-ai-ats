import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { iconFor, StatusChip, timeAgo, type ConnectorView } from "@/components/integrations/shared";
import { api } from "@/lib/api";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/integrations/$type")({ component: ConnectorPage });

interface Log {
  id: string;
  at: string;
  action: string;
  method: string | null;
  url: string | null;
  status: number | null;
  ok: boolean;
  durationMs: number;
  error: string | null;
  requestHeaders: unknown;
  requestBody: string | null;
  responseBody: string | null;
}
interface Detail extends ConnectorView {
  config: Record<string, string>;
  configFields: { key: string; label: string; help?: string; placeholder?: string }[];
  credentialFields: {
    key: string;
    label: string;
    help?: string;
    secret?: boolean;
    required?: boolean;
    isSet: boolean;
  }[];
  permissions: { scope: string; label: string; needsApproval?: boolean; granted: boolean }[];
  scopesMissing: string[];
  dependsOn: string[];
  oauth: { scopes: string[] } | null;
  usage: Record<string, number>;
  actions: { name: string; label: string; description: string; write: boolean }[];
  logs: Log[];
}

function Card({
  title,
  children,
  className,
}: {
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("surface-card p-5", className)}>
      <h2 className="mb-3 text-lg">{title}</h2>
      {children}
    </section>
  );
}

function ConnectorPage() {
  const { type } = Route.useParams();
  const qc = useQueryClient();
  const { data: session } = useSession();
  const isAdmin = !!session && can(session.user.roles, "integrations.manage");
  const q = useQuery({
    queryKey: ["connector", type],
    queryFn: () => api<Detail>(`/connectors/${type}`),
  });
  const d = q.data;
  const [config, setConfig] = useState<Record<string, string>>({});
  const [creds, setCreds] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (d) setConfig(d.config ?? {});
  }, [d]);

  const refresh = (next: Detail) => {
    qc.setQueryData(["connector", type], next);
    void qc.invalidateQueries({ queryKey: ["connectors"] });
    void qc.invalidateQueries({ queryKey: ["connectors-summary"] });
  };
  const fail = (e: unknown) =>
    setMessage({ ok: false, text: e instanceof Error ? e.message : "Something went wrong" });
  const save = useMutation({
    mutationFn: (mode?: string) =>
      api<Detail>(`/connectors/${type}`, {
        method: "PUT",
        body: {
          config,
          credentials: Object.fromEntries(Object.entries(creds).filter(([, v]) => v)),
          ...(mode ? { mode } : {}),
        },
      }),
    onSuccess: (r) => {
      setCreds({});
      refresh(r);
      setMessage({ ok: true, text: "Saved." });
    },
    onError: fail,
  });
  const test = useMutation({
    mutationFn: () =>
      api<{ result: { ok: boolean; message: string }; connector: Detail }>(
        `/connectors/${type}/test`,
        { method: "POST" },
      ),
    onSuccess: (r) => {
      refresh(r.connector);
      setMessage({ ok: r.result.ok, text: r.result.message });
    },
    onError: fail,
  });
  const toggle = useMutation({
    mutationFn: (on: boolean) =>
      api<Detail>(`/connectors/${type}/${on ? "enable" : "disable"}`, { method: "POST" }),
    onSuccess: (r) => {
      refresh(r);
      setMessage(null);
    },
    onError: fail,
  });
  const disconnect = useMutation({
    mutationFn: () => api<Detail>(`/connectors/${type}/disconnect`, { method: "POST" }),
    onSuccess: (r) => {
      refresh(r);
      setMessage({ ok: true, text: "Disconnected. Saved keys were removed." });
    },
    onError: fail,
  });
  const oauth = useMutation({
    mutationFn: () => api<{ url: string }>(`/connectors/${type}/oauth`, { method: "POST" }),
    onSuccess: (r) => {
      window.location.href = r.url;
    },
    onError: fail,
  });

  const crumbs = [
    { label: "Home", to: "/" },
    { label: "Integrations", to: "/integrations" },
    { label: d?.name ?? "Connector" },
  ];
  if (q.isPending)
    return (
      <>
        <PageHeader title="Integration" crumbs={crumbs} />
        <Skeleton className="h-64" />
      </>
    );
  if (q.isError || !d)
    return (
      <>
        <PageHeader title="Integration" crumbs={crumbs} />
        <p role="alert" className="surface-card p-5 text-sm text-pole-text">
          Could not load this integration.
        </p>
      </>
    );
  const Icon = iconFor(d.icon);
  const canSwitch = d.availability !== "waiting";

  return (
    <>
      <PageHeader
        title={d.name}
        description={d.description}
        crumbs={crumbs}
        actions={
          <>
            <StatusChip status={d.status} />
            {d.availability !== "live" && (
              <Badge variant="warning">
                {d.availability === "waiting" ? "Waiting" : "Partly built"}
              </Badge>
            )}
          </>
        }
      />
      {d.availabilityNote && (
        <p className="mb-4 rounded-xl bg-warning/15 px-4 py-3 text-sm text-warning-text">
          {d.availabilityNote}
        </p>
      )}
      {d.status === "error" && d.lastError && (
        <p role="alert" className="mb-4 rounded-xl bg-pole/10 px-4 py-3 text-sm text-pole-text">
          Last check failed: {d.lastError}
        </p>
      )}
      {message && (
        <p
          role="status"
          className={cn(
            "mb-4 rounded-xl px-4 py-3 text-sm",
            message.ok ? "bg-success/15 text-success-text" : "bg-pole/10 text-pole-text",
          )}
        >
          {message.text}
        </p>
      )}

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="min-w-0 space-y-5 lg:col-span-2">
          <Card title="Connection">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <Icon className="size-5 text-primary-text" aria-hidden="true" />
                <div className="text-sm">
                  <div className="font-semibold">{d.account ?? "No account connected"}</div>
                  <div className="text-xs text-muted-foreground">
                    Last checked {timeAgo(d.lastCheckedAt)}
                  </div>
                </div>
              </div>
              <label className="flex items-center gap-2 text-sm font-semibold">
                <button
                  type="button"
                  role="switch"
                  aria-checked={d.enabled}
                  aria-label={`Switch ${d.name} on or off`}
                  disabled={!isAdmin || !canSwitch || toggle.isPending}
                  onClick={() => toggle.mutate(!d.enabled)}
                  className={cn(
                    "relative h-6 w-11 rounded-full transition-colors disabled:opacity-50",
                    d.enabled ? "bg-primary" : "bg-muted-foreground/40",
                  )}
                >
                  <span
                    className={cn(
                      "absolute top-0.5 size-5 rounded-full bg-white transition-all",
                      d.enabled ? "left-5" : "left-0.5",
                    )}
                  />
                </button>
                {d.enabled ? "On" : "Off"}
              </label>
            </div>

            {d.modes.length > 1 && (
              <fieldset className="mb-4" disabled={!isAdmin}>
                <legend className="mb-1 text-sm font-semibold">How it connects</legend>
                <div className="flex flex-wrap gap-2" role="radiogroup">
                  {d.modes.map((m) => (
                    <button
                      key={m}
                      type="button"
                      role="radio"
                      aria-checked={d.mode === m}
                      onClick={() => save.mutate(m)}
                      className={cn(
                        "rounded-xl border px-3 py-2 text-left text-sm",
                        d.mode === m ? "border-primary bg-accent" : "hover:bg-muted",
                      )}
                    >
                      <span className="block font-semibold">
                        {m === "native" ? "Native" : "Via HRIS"}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {m === "native"
                          ? "Magnet holds the key"
                          : "HRIS sends with its own connection"}
                      </span>
                    </button>
                  ))}
                </div>
              </fieldset>
            )}

            {d.dependsOn.length > 0 && (
              <p className="mb-3 text-sm text-muted-foreground">
                Uses the connection set up under {d.dependsOn.join(", ")}.
              </p>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              {d.configFields.map((f) => (
                <label key={f.key} className="block text-sm">
                  <span className="mb-1 block font-semibold">{f.label}</span>
                  <Input
                    value={config[f.key] ?? ""}
                    placeholder={f.placeholder}
                    disabled={!isAdmin}
                    onChange={(e) => setConfig({ ...config, [f.key]: e.target.value })}
                  />
                  {f.help && (
                    <span className="mt-1 block text-xs text-muted-foreground">{f.help}</span>
                  )}
                </label>
              ))}
              {d.credentialFields.map((f) => (
                <label key={f.key} className="block text-sm">
                  <span className="mb-1 flex items-center gap-2 font-semibold">
                    {f.label}
                    {f.isSet && <Badge variant="success">Saved</Badge>}
                  </span>
                  <Input
                    type={f.secret === false ? "text" : "password"}
                    autoComplete="off"
                    value={creds[f.key] ?? ""}
                    disabled={!isAdmin}
                    placeholder={f.isSet ? "Saved. Type to replace." : ""}
                    onChange={(e) => setCreds({ ...creds, [f.key]: e.target.value })}
                  />
                  {f.help && (
                    <span className="mt-1 block text-xs text-muted-foreground">{f.help}</span>
                  )}
                </label>
              ))}
            </div>
            {d.configFields.length + d.credentialFields.length === 0 && (
              <p className="text-sm text-muted-foreground">Nothing to fill in here.</p>
            )}
            {isAdmin ? (
              <div className="mt-4 flex flex-wrap gap-2">
                <Button onClick={() => save.mutate(undefined)} disabled={save.isPending}>
                  Save
                </Button>
                <Button variant="outline" onClick={() => test.mutate()} disabled={test.isPending}>
                  {test.isPending ? "Testing..." : "Test connection"}
                </Button>
                {d.oauth && (
                  <Button variant="outline" onClick={() => oauth.mutate()}>
                    Connect with sign-in
                  </Button>
                )}
                <Button
                  variant="ghost"
                  onClick={() => {
                    if (window.confirm("Remove the saved keys and switch this off?"))
                      disconnect.mutate();
                  }}
                >
                  Disconnect
                </Button>
              </div>
            ) : (
              <p className="mt-4 text-sm text-muted-foreground">
                Only a Magnet Admin can change this.
              </p>
            )}
          </Card>

          {d.permissions.length > 0 && (
            <Card title="Permissions">
              <ul className="divide-y text-sm">
                {d.permissions.map((p) => (
                  <li key={p.scope} className="flex items-center justify-between gap-3 py-2">
                    <span>
                      <span className="font-semibold">{p.label}</span>
                      <span className="block text-xs text-muted-foreground">{p.scope}</span>
                    </span>
                    {p.granted ? (
                      <Badge variant="success">Granted</Badge>
                    ) : p.needsApproval ? (
                      <Badge variant="warning">Waiting for LinkedIn access</Badge>
                    ) : (
                      <Badge variant="muted">Not granted</Badge>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card title="Recent calls">
            {d.logs.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No calls yet. Run a test to see the request and response here. Secrets are always
                hidden.
              </p>
            ) : (
              <ul className="divide-y text-sm">
                {d.logs.map((l) => (
                  <li key={l.id} className="py-2">
                    <details>
                      <summary className="flex cursor-pointer flex-wrap items-center gap-2">
                        <Badge variant={l.ok ? "success" : "pole"}>{l.status ?? "failed"}</Badge>
                        <span className="font-semibold">{l.action}</span>
                        <span className="text-xs text-muted-foreground">
                          {timeAgo(l.at)} · {l.durationMs} ms
                        </span>
                        {l.error && <span className="text-xs text-pole-text">{l.error}</span>}
                      </summary>
                      <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-muted p-3 text-xs whitespace-pre-wrap break-all">{`${l.method} ${l.url}\n\n${JSON.stringify(l.requestHeaders)}\n${l.requestBody ?? ""}\n\n--- response ---\n${l.responseBody ?? l.error ?? ""}`}</pre>
                    </details>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="min-w-0 space-y-5">
          <Card title="Usage this month">
            <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-sm">
              <dt className="text-muted-foreground">Calls</dt>
              <dd>{d.usage.calls ?? 0}</dd>
              <dt className="text-muted-foreground">Errors</dt>
              <dd>{d.usage.errors ?? 0}</dd>
              <dt className="text-muted-foreground">Messages sent</dt>
              <dd>{d.usage.messages ?? 0}</dd>
              <dt className="text-muted-foreground">Last sync</dt>
              <dd>{timeAgo(d.lastSyncAt)}</dd>
            </dl>
          </Card>
          <Card title="Scopes">
            {d.scopesMissing.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing missing.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {d.scopesMissing.map((s) => (
                  <li key={s} className="flex items-center gap-2">
                    <Badge variant="muted">Missing</Badge>
                    <span className="break-all text-xs">{s}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Used by">
            <p className="text-sm text-muted-foreground">
              No workflows or jobs use this yet. They appear here once automations arrive.
            </p>
            {d.actions.length > 0 && (
              <ul className="mt-3 space-y-1 text-sm">
                {d.actions.map((a) => (
                  <li key={a.name}>
                    <span className="font-semibold">{a.label}</span>{" "}
                    <span className="text-xs text-muted-foreground">
                      {a.write ? "writes" : "reads"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {d.docsUrl && (
            <a
              className="block text-sm text-primary-text underline"
              href={d.docsUrl}
              target="_blank"
              rel="noreferrer"
            >
              Provider documentation
            </a>
          )}
        </div>
      </div>
    </>
  );
}

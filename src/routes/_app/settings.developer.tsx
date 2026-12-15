import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Copy } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { timeAgo } from "@/components/integrations/shared";
import { api } from "@/lib/api";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/settings/developer")({ component: DeveloperPage });

interface Key {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  rateLimitPerMin: number;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}
interface Sub {
  id: string;
  url: string;
  description: string | null;
  events: string[];
  enabled: boolean;
  includeSensitive: boolean;
}
interface Delivery {
  id: string;
  eventType: string;
  status: string;
  attempts: number;
  lastStatusCode: number | null;
  lastError: string | null;
  createdAt: string;
}
interface Source {
  id: string;
  name: string;
  targetEvent: string;
  enabled: boolean;
  hmac: boolean;
  url: string;
  lastReceivedAt: string | null;
}

const TABS = [
  ["keys", "API keys"],
  ["in", "Webhooks in"],
  ["out", "Webhooks out"],
  ["mcp", "MCP and OpenAPI"],
] as const;

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="surface-card mb-5 p-5">
      <h2 className="mb-3 text-lg">{title}</h2>
      {children}
    </section>
  );
}
function Secret({ label, value, onDone }: { label: string; value: string; onDone: () => void }) {
  return (
    <div role="status" className="mb-4 rounded-xl bg-warning/15 p-4 text-sm">
      <p className="font-semibold text-warning-text">{label} Copy it now. It is shown only once.</p>
      <div className="mt-2 flex items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded-lg bg-card px-3 py-2 text-xs">
          {value}
        </code>
        <Button size="sm" variant="outline" onClick={() => navigator.clipboard?.writeText(value)}>
          <Copy /> Copy
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}
const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");

function Keys() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["dev-keys"],
    queryFn: () => api<{ keys: Key[] }>("/developer/keys"),
  });
  const [name, setName] = useState("");
  const [write, setWrite] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const done = () => qc.invalidateQueries({ queryKey: ["dev-keys"] });
  const create = useMutation({
    mutationFn: () =>
      api<{ plaintext: string }>("/developer/keys", {
        method: "POST",
        body: { name, scopes: write ? ["read", "write"] : ["read"] },
      }),
    onSuccess: (r) => {
      setSecret(r.plaintext);
      setName("");
      setErr("");
      void done();
    },
    onError: (e) => setErr(errText(e)),
  });
  const rotate = useMutation({
    mutationFn: (id: string) =>
      api<{ plaintext: string }>(`/developer/keys/${id}/rotate`, { method: "POST" }),
    onSuccess: (r) => {
      setSecret(r.plaintext);
      void done();
    },
    onError: (e) => setErr(errText(e)),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/developer/keys/${id}`, { method: "DELETE" }),
    onSuccess: done,
    onError: (e) => setErr(errText(e)),
  });
  return (
    <>
      {secret && <Secret label="Your new API key." value={secret} onDone={() => setSecret(null)} />}
      {err && (
        <p role="alert" className="mb-3 text-sm text-pole-text">
          {err}
        </p>
      )}
      <Card title="Create a key">
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <label className="block min-w-48 flex-1 text-sm">
            <span className="mb-1 block font-semibold">Name</span>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Zapier, reporting script..."
              required
              maxLength={80}
            />
          </label>
          <label className="flex h-10 items-center gap-2 text-sm">
            <input type="checkbox" checked={write} onChange={(e) => setWrite(e.target.checked)} />{" "}
            Allow changes (write)
          </label>
          <Button type="submit" disabled={create.isPending || !name.trim()}>
            Create key
          </Button>
        </form>
        <p className="mt-2 text-xs text-muted-foreground">
          A key acts as you, with your role. Read keys can only look. Each key is limited to 120
          requests a minute.
        </p>
      </Card>
      <Card title="Your keys">
        {q.isPending ? (
          <Skeleton className="h-16" />
        ) : q.data!.keys.length === 0 ? (
          <p className="text-sm text-muted-foreground">No keys yet.</p>
        ) : (
          <ul className="divide-y text-sm">
            {q.data!.keys.map((k) => (
              <li key={k.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 font-semibold">
                    {k.name}
                    {k.revokedAt ? (
                      <Badge variant="pole">Revoked</Badge>
                    ) : (
                      <Badge variant="success">Active</Badge>
                    )}
                    {k.scopes.map((s) => (
                      <Badge key={s} variant="muted">
                        {s}
                      </Badge>
                    ))}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    <code>{k.prefix}...</code> · last used {timeAgo(k.lastUsedAt)} · created{" "}
                    {timeAgo(k.createdAt)}
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      if (window.confirm("Rotate this key? The old value stops working at once."))
                        rotate.mutate(k.id);
                    }}
                  >
                    Rotate
                  </Button>
                  {!k.revokedAt && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        if (window.confirm("Revoke this key?")) revoke.mutate(k.id);
                      }}
                    >
                      Revoke
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

function HooksIn() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["dev-sources"],
    queryFn: () => api<{ sources: Source[] }>("/developer/webhooks/sources"),
  });
  const [name, setName] = useState("");
  const [hmac, setHmac] = useState(true);
  const [mapper, setMapper] = useState("data.email=email\ndata.name=full_name");
  const [secret, setSecret] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const log = useQuery({
    queryKey: ["dev-source-log", open],
    enabled: !!open,
    queryFn: () =>
      api<{
        log: {
          id: string;
          at: string;
          status: string;
          error: string | null;
          payload: string | null;
        }[];
      }>(`/developer/webhooks/sources/${open}/log`),
  });
  const parse = () =>
    mapper
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const [from, to] = l.split("=");
        return { from: from.trim(), to: (to ?? from).trim() };
      });
  const create = useMutation({
    mutationFn: () =>
      api<{ hmacSecret: string | null }>("/developer/webhooks/sources", {
        method: "POST",
        body: { name, hmac, mapper: parse() },
      }),
    onSuccess: (r) => {
      setSecret(r.hmacSecret);
      setName("");
      setErr("");
      void qc.invalidateQueries({ queryKey: ["dev-sources"] });
    },
    onError: (e) => setErr(errText(e)),
  });
  const replay = useMutation({
    mutationFn: (id: string) => api(`/developer/webhooks/log/${id}/replay`, { method: "POST" }),
    onSuccess: () => log.refetch(),
  });
  const del = useMutation({
    mutationFn: (id: string) => api(`/developer/webhooks/sources/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["dev-sources"] }),
  });
  return (
    <>
      {secret && (
        <Secret
          label="Signing secret for this source. Send HMAC-SHA256 of the raw body as x-signature-256."
          value={secret}
          onDone={() => setSecret(null)}
        />
      )}
      {err && (
        <p role="alert" className="mb-3 text-sm text-pole-text">
          {err}
        </p>
      )}
      <Card title="New incoming webhook">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <label className="block text-sm">
            <span className="mb-1 block font-semibold">Name</span>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Typeform leads"
              required
              maxLength={80}
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-semibold">Field mapper</span>
            <textarea
              className="min-h-20 w-full rounded-lg border border-input bg-card px-3 py-2 font-mono text-xs"
              value={mapper}
              onChange={(e) => setMapper(e.target.value)}
            />
            <span className="text-xs text-muted-foreground">
              One per line: where it is in the incoming JSON = Magnet field name.
            </span>
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={hmac} onChange={(e) => setHmac(e.target.checked)} />{" "}
            Check a signature (recommended)
          </label>
          <Button type="submit" disabled={create.isPending || !name.trim()}>
            Create URL
          </Button>
        </form>
      </Card>
      <Card title="Incoming webhooks">
        {q.isPending ? (
          <Skeleton className="h-16" />
        ) : q.data!.sources.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            None yet. Create one to get a URL that tools like Zapier, Make and forms can post to.
          </p>
        ) : (
          <ul className="divide-y text-sm">
            {q.data!.sources.map((s) => (
              <li key={s.id} className="py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 font-semibold">
                      {s.name}
                      {s.hmac && <Badge variant="muted">Signed</Badge>}
                    </div>
                    <code className="block break-all text-xs text-muted-foreground">{s.url}</code>
                    <span className="text-xs text-muted-foreground">
                      Last received {timeAgo(s.lastReceivedAt)}
                    </span>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setOpen(open === s.id ? null : s.id)}
                    >
                      Requests
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        if (window.confirm("Delete this URL?")) del.mutate(s.id);
                      }}
                    >
                      Delete
                    </Button>
                  </div>
                </div>
                {open === s.id && (
                  <ul className="mt-2 space-y-2">
                    {(log.data?.log ?? []).map((l) => (
                      <li key={l.id} className="rounded-lg bg-muted p-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span>
                            <Badge variant={l.status === "accepted" ? "success" : "pole"}>
                              {l.status}
                            </Badge>{" "}
                            {timeAgo(l.at)} {l.error}
                          </span>
                          <Button size="sm" variant="ghost" onClick={() => replay.mutate(l.id)}>
                            Replay
                          </Button>
                        </div>
                        <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all">
                          {l.payload}
                        </pre>
                      </li>
                    ))}
                    {log.data && log.data.log.length === 0 && (
                      <li className="text-xs text-muted-foreground">Nothing received yet.</li>
                    )}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

function HooksOut() {
  const qc = useQueryClient();
  const subs = useQuery({
    queryKey: ["dev-subs"],
    queryFn: () => api<{ subscriptions: Sub[] }>("/developer/webhooks/subscriptions"),
  });
  const events = useQuery({
    queryKey: ["dev-events"],
    queryFn: () => api<{ events: string[] }>("/developer/events"),
  });
  const deliveries = useQuery({
    queryKey: ["dev-deliveries"],
    queryFn: () => api<{ deliveries: Delivery[] }>("/developer/webhooks/deliveries"),
  });
  const [url, setUrl] = useState("");
  const [picked, setPicked] = useState<string[]>(["candidate.created"]);
  const [secret, setSecret] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["dev-subs"] });
    void qc.invalidateQueries({ queryKey: ["dev-deliveries"] });
  };
  const create = useMutation({
    mutationFn: () =>
      api<{ secret: string }>("/developer/webhooks/subscriptions", {
        method: "POST",
        body: { url, events: picked },
      }),
    onSuccess: (r) => {
      setSecret(r.secret);
      setUrl("");
      setErr("");
      refresh();
    },
    onError: (e) => setErr(errText(e)),
  });
  const test = useMutation({
    mutationFn: (id: string) =>
      api(`/developer/webhooks/subscriptions/${id}/test`, { method: "POST" }),
    onSuccess: refresh,
  });
  const del = useMutation({
    mutationFn: (id: string) =>
      api(`/developer/webhooks/subscriptions/${id}`, { method: "DELETE" }),
    onSuccess: refresh,
  });
  const redeliver = useMutation({
    mutationFn: (id: string) =>
      api(`/developer/webhooks/deliveries/${id}/redeliver`, { method: "POST" }),
    onSuccess: refresh,
  });
  return (
    <>
      {secret && (
        <Secret
          label="Signing secret (Standard Webhooks)."
          value={secret}
          onDone={() => setSecret(null)}
        />
      )}
      {err && (
        <p role="alert" className="mb-3 text-sm text-pole-text">
          {err}
        </p>
      )}
      <Card title="New subscription">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <label className="block text-sm">
            <span className="mb-1 block font-semibold">Send to (https)</span>
            <Input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com/hooks/magnet"
              required
            />
          </label>
          <fieldset>
            <legend className="mb-1 text-sm font-semibold">Events</legend>
            <div className="flex max-h-40 flex-wrap gap-2 overflow-auto">
              {(events.data?.events ?? []).map((ev) => (
                <label
                  key={ev}
                  className={cn(
                    "cursor-pointer rounded-full border px-3 py-1 text-xs",
                    picked.includes(ev) ? "border-primary bg-accent" : "hover:bg-muted",
                  )}
                >
                  <input
                    type="checkbox"
                    className="sr-only"
                    checked={picked.includes(ev)}
                    onChange={() =>
                      setPicked(
                        picked.includes(ev) ? picked.filter((x) => x !== ev) : [...picked, ev],
                      )
                    }
                  />
                  {ev}
                </label>
              ))}
            </div>
          </fieldset>
          <Button type="submit" disabled={create.isPending || !url || picked.length === 0}>
            Add subscription
          </Button>
        </form>
      </Card>
      <Card title="Subscriptions">
        {subs.isPending ? (
          <Skeleton className="h-16" />
        ) : subs.data!.subscriptions.length === 0 ? (
          <p className="text-sm text-muted-foreground">None yet.</p>
        ) : (
          <ul className="divide-y text-sm">
            {subs.data!.subscriptions.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div className="min-w-0">
                  <code className="block break-all text-xs">{s.url}</code>
                  <span className="text-xs text-muted-foreground">{s.events.join(", ")}</span>
                </div>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => test.mutate(s.id)}>
                    Send test
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      if (window.confirm("Delete?")) del.mutate(s.id);
                    }}
                  >
                    Delete
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Delivery log">
        {deliveries.data?.deliveries.length ? (
          <ul className="divide-y text-sm">
            {deliveries.data.deliveries.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="flex flex-wrap items-center gap-2">
                  <Badge
                    variant={
                      d.status === "delivered"
                        ? "success"
                        : d.status === "dead"
                          ? "pole"
                          : "warning"
                    }
                  >
                    {d.status}
                  </Badge>
                  <span className="font-semibold">{d.eventType}</span>
                  <span className="text-xs text-muted-foreground">
                    {d.attempts} tries {d.lastStatusCode ? `· HTTP ${d.lastStatusCode}` : ""}{" "}
                    {d.lastError ?? ""}
                  </span>
                </span>
                <Button size="sm" variant="ghost" onClick={() => redeliver.mutate(d.id)}>
                  Redeliver
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No deliveries yet.</p>
        )}
      </Card>
    </>
  );
}

function Mcp() {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const rows: [string, string][] = [
    ["MCP address", `${origin}/mcp`],
    ["OpenAPI file", `${origin}/api/v1/openapi.json`],
    ["REST API base", `${origin}/api/v1`],
  ];
  return (
    <Card title="Connect other tools">
      <dl className="grid gap-3 text-sm sm:grid-cols-[10rem_1fr]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="font-semibold">{k}</dt>
            <dd>
              <code className="break-all text-xs">{v}</code>
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 text-sm text-muted-foreground">
        In an AI app or Zapier, send your API key as a Bearer token. Read keys can look; write keys
        can also change things, and every change tool shows a preview first. Connected AI apps with
        sign-in (OAuth) arrive in a later phase.
      </p>
      <Button asChild variant="outline" className="mt-3">
        <a href="/api/v1/openapi.json" download="magnet-openapi.json">
          Download OpenAPI file
        </a>
      </Button>
    </Card>
  );
}

function DeveloperPage() {
  const { data: session } = useSession();
  const allowed = !!session && can(session.user.roles, "developer.manage");
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("keys");
  return (
    <>
      <PageHeader
        title="Developer"
        description="API keys, webhooks and the MCP connection."
        crumbs={[
          { label: "Home", to: "/" },
          { label: "Settings", to: "/settings" },
          { label: "Developer" },
        ]}
      />
      {session && !allowed ? (
        <p className="surface-card p-5 text-sm text-muted-foreground">
          Only a Magnet Admin can open Developer settings.
        </p>
      ) : (
        <>
          <div role="tablist" className="mb-5 flex gap-1 overflow-x-auto border-b">
            {TABS.map(([id, label]) => (
              <button
                key={id}
                role="tab"
                aria-selected={tab === id}
                onClick={() => setTab(id)}
                className={cn(
                  "shrink-0 border-b-2 px-4 py-2 text-sm font-semibold",
                  tab === id
                    ? "border-primary text-primary-text"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </button>
            ))}
          </div>
          {tab === "keys" && <Keys />}
          {tab === "in" && <HooksIn />}
          {tab === "out" && <HooksOut />}
          {tab === "mcp" && <Mcp />}
        </>
      )}
    </>
  );
}

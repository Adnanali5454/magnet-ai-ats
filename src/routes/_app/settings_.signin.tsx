import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { CheckCircle2, CircleAlert, Plug, RefreshCw, Save } from "lucide-react";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { ROLE_DEFINITIONS, can, type RoleKey } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/settings_/signin")({ component: SigninSettings });

interface Data {
  entra: { configured: boolean; redirectUri: string; envNames: string[] };
  allowedDomains: string[];
  roleMapping: Record<string, RoleKey[]>;
  bridgeRoles: { key: string; label: string }[];
  bridge: { configured: boolean; url: string | null };
  org: { kind: string; count: number; fetchedAt: string }[];
  recent: { id: string; at: string; action: string; who: string | null; reason: string | null }[];
}

const ACTIONS: Record<string, string> = {
  "auth.sign_in": "Signed in",
  "auth.denied": "Turned away",
  "auth.roles_changed": "Roles changed",
  "auth.bridge_grace": "Signed in while HRIS was away",
  "auth.dev_login": "Development sign-in",
};

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section className="surface-card p-5 sm:p-6">
      <h2 className="text-lg">{title}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function SigninSettings() {
  const { data: session } = useSession();
  const qc = useQueryClient();
  const allowed = !!session?.user && can(session.user.roles, "settings.manage");
  const q = useQuery({
    queryKey: ["signin-settings"],
    queryFn: () => api<Data>("/settings-signin"),
    enabled: allowed,
  });
  const [domains, setDomains] = useState("");
  const [mapping, setMapping] = useState<Record<string, RoleKey[]>>({});
  useEffect(() => {
    if (q.data) {
      setDomains(q.data.allowedDomains.join(", "));
      setMapping(q.data.roleMapping);
    }
  }, [q.data]);

  const save = useMutation({
    mutationFn: () =>
      api("/settings-signin", {
        method: "PUT",
        body: { allowedDomains: domains.split(/[\s,]+/).filter(Boolean), roleMapping: mapping },
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["signin-settings"] }),
  });
  const test = useMutation({
    mutationFn: () =>
      api<{ ok: boolean; message?: string; serviceUser?: string | null; ms: number }>(
        "/settings-signin-test",
        { method: "POST", body: {} },
      ),
  });
  const org = useMutation({
    mutationFn: () =>
      api<{ ok: boolean; message?: string }>("/settings-signin-org", { method: "POST", body: {} }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["signin-settings"] }),
  });

  const toggle = (bridgeRole: string, role: RoleKey) =>
    setMapping((m) => {
      const cur = m[bridgeRole] ?? [];
      return {
        ...m,
        [bridgeRole]: cur.includes(role) ? cur.filter((r) => r !== role) : [...cur, role],
      };
    });

  const crumbs = [
    { label: "Home", to: "/" },
    { label: "Settings", to: "/settings" },
    { label: "Sign-in" },
  ];
  if (!allowed && session)
    return (
      <>
        <PageHeader
          title="Sign-in"
          crumbs={crumbs}
          description="Only a Magnet Admin can see this page."
        />
      </>
    );
  const d = q.data;
  return (
    <>
      <PageHeader
        title="Sign-in"
        crumbs={crumbs}
        description="Who can sign in to Magnet, which roles they get from HRIS, and whether the connection works."
      />
      {!d ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          <Section
            title="Microsoft sign-in"
            description="Staff sign in with their Microsoft work account."
          >
            <div className="flex items-center gap-2 text-sm">
              <Badge variant={d.entra.configured ? "success" : "warning"}>
                {d.entra.configured ? "On" : "Not set up"}
              </Badge>
              {!d.entra.configured && (
                <span className="text-muted-foreground">
                  The sign-in page hides the Microsoft button until it is set up.
                </span>
              )}
            </div>
            <p className="mt-3 text-sm text-muted-foreground">
              Register this redirect address in the Microsoft app:
            </p>
            <p className="mt-1 break-all rounded-lg bg-muted px-3 py-2 font-mono text-xs">
              {d.entra.redirectUri}
            </p>
            {!d.entra.configured && (
              <p className="mt-3 text-sm text-muted-foreground">
                Then add {d.entra.envNames.join(", ")} to the server setup and restart Magnet.
              </p>
            )}
          </Section>

          <Section
            title="HRIS connection"
            description="Magnet asks HRIS who a person is and which roles they hold."
          >
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge variant={d.bridge.configured ? "success" : "warning"}>
                {d.bridge.configured ? "Set up" : "Not set up"}
              </Badge>
              {d.bridge.url && (
                <span className="break-all text-muted-foreground">{d.bridge.url}</span>
              )}
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => test.mutate()} disabled={test.isPending}>
                <Plug /> {test.isPending ? "Testing..." : "Test connection"}
              </Button>
              <Button variant="outline" onClick={() => org.mutate()} disabled={org.isPending}>
                <RefreshCw /> Refresh company structure
              </Button>
            </div>
            {test.data && (
              <p
                role="status"
                className={cn(
                  "mt-3 flex items-start gap-2 text-sm",
                  test.data.ok ? "text-success-text" : "text-destructive",
                )}
              >
                {test.data.ok ? (
                  <CheckCircle2 className="mt-0.5 size-4" />
                ) : (
                  <CircleAlert className="mt-0.5 size-4" />
                )}
                {test.data.ok
                  ? `Connected as ${test.data.serviceUser ?? "the service user"} (${test.data.ms} ms).`
                  : test.data.message}
              </p>
            )}
            {org.data && (
              <p role="status" className="mt-2 text-sm">
                {org.data.ok ? "Company structure updated." : org.data.message}
              </p>
            )}
            {d.org.length > 0 && (
              <p className="mt-3 text-xs text-muted-foreground">
                Saved: {d.org.map((o) => `${o.count} ${o.kind.replace("_", " ")}`).join(", ")}.
              </p>
            )}
          </Section>

          <Section
            title="Who may sign in"
            description="Only email addresses on these domains get in, and only if HRIS knows them."
          >
            <label className="block text-sm font-semibold">
              Allowed domains
              <Input
                className="mt-1.5 font-normal"
                value={domains}
                onChange={(e) => setDomains(e.target.value)}
                placeholder="example.com"
              />
            </label>
            <p className="mt-1 text-xs text-muted-foreground">Separate several with commas.</p>
          </Section>

          <Section
            title="Roles from HRIS"
            description="Pick which Magnet roles each HRIS role gives. A person with no matching role cannot sign in."
          >
            <ul className="divide-y">
              {d.bridgeRoles.map((b) => (
                <li key={b.key} className="py-2.5">
                  <p className="text-sm font-semibold">{b.label}</p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {ROLE_DEFINITIONS.map((r) => {
                      const on = (mapping[b.key] ?? []).includes(r.key);
                      return (
                        <button
                          key={r.key}
                          type="button"
                          aria-pressed={on}
                          onClick={() => toggle(b.key, r.key)}
                          className={cn(
                            "rounded-full border px-2.5 py-1 text-xs font-semibold",
                            on ? "border-primary bg-accent" : "hover:bg-muted",
                          )}
                        >
                          {r.name}
                        </button>
                      );
                    })}
                  </div>
                </li>
              ))}
            </ul>
            <div className="mt-4 flex items-center gap-3">
              <Button onClick={() => save.mutate()} disabled={save.isPending}>
                <Save /> {save.isPending ? "Saving..." : "Save"}
              </Button>
              {save.isSuccess && (
                <span role="status" className="text-sm">
                  Saved.
                </span>
              )}
              {save.isError && (
                <span role="alert" className="text-sm text-destructive">
                  {(save.error as Error).message}
                </span>
              )}
            </div>
          </Section>

          <div className="lg:col-span-2">
            <Section
              title="Recent sign-ins and turn-aways"
              description="The latest 25 events from the audit log."
            >
              {d.recent.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nothing yet.</p>
              ) : (
                <ul className="divide-y text-sm">
                  {d.recent.map((r) => (
                    <li
                      key={r.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-2"
                    >
                      <span>
                        <span className="font-semibold">{ACTIONS[r.action] ?? r.action}</span>{" "}
                        <span className="break-all text-muted-foreground">{r.who}</span>
                        {r.reason && (
                          <Badge variant="muted" className="ml-2">
                            {r.reason.replaceAll("_", " ")}
                          </Badge>
                        )}
                      </span>
                      <time className="text-xs text-muted-foreground">
                        {new Date(r.at).toLocaleString()}
                      </time>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </div>
        </div>
      )}
    </>
  );
}

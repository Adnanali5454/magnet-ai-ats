import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { Monitor, Moon, Plug, Sun } from "lucide-react";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useTheme, type Theme } from "@/hooks/use-theme";
import { api } from "@/lib/api";
import { ROLE_DEFINITIONS, can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/settings/")({ component: SettingsPage });

const THEMES: { id: Theme; label: string; icon: typeof Sun }[] = [
  { id: "light", label: "Light", icon: Sun },
  { id: "dark", label: "Dark", icon: Moon },
  { id: "system", label: "Same as my device", icon: Monitor },
];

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

function SettingsPage() {
  const { data: session } = useSession();
  const { theme, setTheme } = useTheme();
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => api<{ status: string; version: string; db: string }>("/health"),
  });
  const user = session?.user;
  const isAdmin = !!user && can(user.roles, "settings.manage");

  return (
    <>
      <PageHeader
        title="Settings"
        description="Your profile, this workspace, who can do what, and how Magnet looks."
      />
      <div className="grid gap-5 lg:grid-cols-2">
        <Section
          title="Your profile"
          description="Taken from your work account. Ask the Magnet admin to change it."
        >
          <dl className="grid grid-cols-[7rem_1fr] gap-y-2 text-sm">
            <dt className="text-muted-foreground">Name</dt>
            <dd className="font-semibold">{user?.name}</dd>
            <dt className="text-muted-foreground">Email</dt>
            <dd className="break-all">{user?.email}</dd>
            <dt className="text-muted-foreground">Workspace</dt>
            <dd>{user?.workspaceName}</dd>
            <dt className="text-muted-foreground">Your roles</dt>
            <dd className="flex flex-wrap gap-1.5">
              {ROLE_DEFINITIONS.filter((r) => user?.roles.includes(r.key)).map((r) => (
                <Badge key={r.key}>{r.name}</Badge>
              ))}
              {user?.roles.length === 0 && <span className="text-muted-foreground">None yet</span>}
            </dd>
          </dl>
        </Section>

        <Section
          title="Appearance"
          description="Pick what is easiest on your eyes. It is remembered on this device."
        >
          <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Theme">
            {THEMES.map((t) => (
              <button
                key={t.id}
                role="radio"
                aria-checked={theme === t.id}
                onClick={() => setTheme(t.id)}
                className={cn(
                  "flex items-center gap-2 rounded-xl border px-3 py-3 text-sm font-semibold",
                  theme === t.id ? "border-primary bg-accent" : "hover:bg-muted",
                )}
              >
                <t.icon className="size-4" aria-hidden="true" /> {t.label}
              </button>
            ))}
          </div>
        </Section>

        <Section
          title="Roles in Magnet"
          description={
            isAdmin
              ? "What each role is for. Assigning roles moves to HRIS access in the next step."
              : "What each role is for."
          }
        >
          <ul className="divide-y">
            {ROLE_DEFINITIONS.map((r) => (
              <li key={r.key} className="py-2.5 text-sm">
                <span className="font-semibold">{r.name}</span>
                {r.external && (
                  <Badge variant="muted" className="ml-2">
                    External
                  </Badge>
                )}
                <p className="text-muted-foreground">{r.description}</p>
              </li>
            ))}
          </ul>
        </Section>

        <div className="space-y-5">
          <Section
            title="Integrations"
            description="HRIS, Microsoft 365, Meta and the rest are set up in one place."
          >
            <Button asChild variant="outline">
              <Link to="/integrations">
                <Plug /> Open Integrations
              </Link>
            </Button>
          </Section>
          {isAdmin && (
            <>
              <Section
                title="Offers, documents and referrals"
                description="Letter templates, who approves offers, document checklists, and the referral bonus rules."
              >
                <Button asChild variant="outline">
                  <Link to="/settings/hiring">Open hiring settings</Link>
                </Button>
              </Section>
              <Section
                title="Background jobs and AI"
                description="Scheduled work, the job queue, and which AI Magnet uses and what it costs."
              >
                <div className="flex flex-wrap gap-2">
                  <Button asChild variant="outline">
                    <Link to="/settings/jobs">Background jobs</Link>
                  </Button>
                  <Button asChild variant="outline">
                    <Link to="/settings/ai">AI settings</Link>
                  </Button>
                  <Button asChild variant="outline">
                    <Link to="/settings/ask">Ask Magnet</Link>
                  </Button>
                  <Button asChild variant="outline">
                    <Link to="/analytics">AI usage and cost</Link>
                  </Button>
                </div>
              </Section>
              <Section
                title="Developer"
                description="API keys, webhooks and the MCP connection for other tools and AI apps."
              >
                <Button asChild variant="outline">
                  <Link to="/settings/developer">
                    <Plug /> Open Developer settings
                  </Link>
                </Button>
              </Section>
              <Section
                title="Sign-in"
                description="Microsoft sign-in, the HRIS connection and who gets which role."
              >
                <Button asChild variant="outline">
                  <Link to="/settings/signin">Open Sign-in settings</Link>
                </Button>
              </Section>
            </>
          )}
          <Section title="About this system" description="For whoever looks after Magnet.">
            <dl className="grid grid-cols-[7rem_1fr] gap-y-2 text-sm">
              <dt className="text-muted-foreground">Status</dt>
              <dd>
                {health.data ? (
                  <Badge variant={health.data.status === "ok" ? "success" : "pole"}>
                    {health.data.status === "ok" ? "Healthy" : "Needs attention"}
                  </Badge>
                ) : (
                  "Checking..."
                )}
              </dd>
              <dt className="text-muted-foreground">Version</dt>
              <dd>{health.data?.version ?? "-"}</dd>
              <dt className="text-muted-foreground">Database</dt>
              <dd>{health.data?.db === "ok" ? "Connected" : (health.data?.db ?? "-")}</dd>
            </dl>
          </Section>
        </div>
      </div>
    </>
  );
}

import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { RoutingPanel } from "@/components/comms/RoutingPanel";
import { PageHeader } from "@/components/shell/PageHeader";
import { Skeleton } from "@/components/ui/skeleton";
import { iconFor, StatusChip, type ConnectorView } from "@/components/integrations/shared";
import { api } from "@/lib/api";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";

export const Route = createFileRoute("/_app/integrations/")({ component: ControlCenter });

const GROUPS = [
  "Identity",
  "Email and Calendar",
  "Messaging",
  "Social and Ads",
  "Job boards",
  "Automation platforms",
  "Data",
  "AI",
  "HRIS and LMS",
  "Developer",
];

function ControlCenter() {
  const { data: session } = useSession();
  const allowed = !!session && can(session.user.roles, "integrations.view");
  const isAdmin = !!session && can(session.user.roles, "integrations.manage");
  const q = useQuery({
    queryKey: ["connectors"],
    enabled: allowed,
    queryFn: () => api<{ connectors: ConnectorView[] }>("/connectors"),
  });
  const list = q.data?.connectors ?? [];
  const count = (s: string) => list.filter((c) => c.status === s).length;

  return (
    <>
      <PageHeader
        title="Integrations"
        description="Every connection in one place: set up, test, switch on or off and see what is wrong."
        crumbs={[{ label: "Home", to: "/" }, { label: "Integrations" }]}
        actions={
          isAdmin ? (
            <Link
              to="/settings/developer"
              className="inline-flex h-10 items-center rounded-lg border border-input bg-card px-4 text-sm font-semibold hover:bg-accent"
            >
              API keys and webhooks
            </Link>
          ) : undefined
        }
      />
      {session && !allowed ? (
        <p className="surface-card p-5 text-sm text-muted-foreground">
          You do not have access to Integrations. Ask a Magnet Admin.
        </p>
      ) : q.isPending ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
      ) : q.isError ? (
        <p role="alert" className="surface-card p-5 text-sm text-pole-text">
          Could not load integrations. Try again in a moment.
        </p>
      ) : (
        <>
          <p className="mb-6 flex flex-wrap gap-x-5 gap-y-1 text-sm" aria-live="polite">
            <span className="text-success-text">{count("ok")} connected</span>
            <span
              className={
                count("error") + count("warning")
                  ? "font-semibold text-pole-text"
                  : "text-muted-foreground"
              }
            >
              {count("error") + count("warning")} need attention
            </span>
            <span className="text-muted-foreground">{count("off")} off</span>
            <span className="text-muted-foreground">{count("not_set_up")} not set up</span>
          </p>
          {GROUPS.map((g) => {
            const items = list.filter((c) => c.group === g);
            if (!items.length) return null;
            return (
              <section key={g} aria-labelledby={`g-${g}`} className="mb-8">
                <h2 id={`g-${g}`} className="mb-3 text-eyebrow">
                  {g}
                </h2>
                {g === "Messaging" && <RoutingPanel />}
                <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {items.map((c) => {
                    const Icon = iconFor(c.icon);
                    return (
                      <li key={c.id}>
                        <Link
                          to="/integrations/$type"
                          params={{ type: c.id }}
                          className="surface-card flex h-full flex-col gap-2 p-4 hover:bg-muted/50"
                        >
                          <span className="flex items-start justify-between gap-2">
                            <span className="flex min-w-0 items-center gap-2 font-semibold">
                              <Icon
                                className="size-4 shrink-0 text-primary-text"
                                aria-hidden="true"
                              />
                              <span className="truncate">{c.name}</span>
                            </span>
                            <StatusChip status={c.status} />
                          </span>
                          <span className="line-clamp-2 text-xs text-muted-foreground">
                            {c.description}
                          </span>
                          {c.availability === "waiting" && c.availabilityNote && (
                            <span className="text-xs text-warning-text">
                              {c.availabilityNote.split(".")[0]}.
                            </span>
                          )}
                          {c.availability === "planned" && (
                            <span className="text-xs text-warning-text">
                              Connection test now, full features in a later phase.
                            </span>
                          )}
                          {c.status === "error" && c.lastError && (
                            <span className="text-xs text-pole-text">{c.lastError}</span>
                          )}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </>
      )}
    </>
  );
}

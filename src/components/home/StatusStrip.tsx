import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Cpu, Plug, Wallet } from "lucide-react";
import { api } from "@/lib/api";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import type { QueueOverview } from "@/server/queue/types";

interface ConnSummary {
  ok: number;
  attention: number;
  off: number;
  notSetUp: number;
}
interface AiSettings {
  usage: { spentUsd: number; budgetUsd: number; percent: number | null };
}

/** Admin status strip: connectors health, background queue and this month's AI budget. Each chip links to where it is fixed. */
export function StatusStrip() {
  const { data: session } = useSession();
  const roles = session?.user.roles ?? [];
  const seeConn = can(roles, "integrations.view");
  const seeAdmin = can(roles, "settings.manage");
  const conn = useQuery({
    queryKey: ["connectors-summary"],
    enabled: seeConn,
    refetchInterval: 60_000,
    queryFn: () => api<ConnSummary>("/connectors/summary"),
  });
  const queue = useQuery({
    queryKey: ["queue", "overview"],
    enabled: seeAdmin,
    refetchInterval: 30_000,
    queryFn: () => api<QueueOverview>("/queue/overview"),
  });
  const ai = useQuery({
    queryKey: ["ai-settings-usage"],
    enabled: seeAdmin,
    queryFn: () => api<AiSettings>("/ai/settings"),
  });
  if (!seeConn && !seeAdmin) return null;
  const chip = "surface-card flex items-center gap-3 px-4 py-3 text-sm hover:bg-muted/50";
  return (
    <section aria-label="Status" data-testid="status-strip" className="mb-8">
      <h2 className="mb-3 text-eyebrow">How Magnet is doing</h2>
      <ul className="grid gap-3 sm:grid-cols-3">
        {seeConn && (
          <li>
            <Link to="/integrations" className={chip}>
              <Plug className="size-5 text-primary-text" aria-hidden="true" />
              <span>
                <span className="block font-semibold">Connections</span>
                <span className="text-xs text-muted-foreground">
                  {conn.data
                    ? `${conn.data.ok} connected, ${conn.data.attention} need attention`
                    : "Checking"}
                </span>
              </span>
            </Link>
          </li>
        )}
        {seeAdmin && (
          <li>
            <Link to="/settings/jobs" className={chip}>
              <Cpu className="size-5 text-primary-text" aria-hidden="true" />
              <span>
                <span className="block font-semibold">Background work</span>
                <span className="text-xs text-muted-foreground">
                  {queue.data
                    ? queue.data.alert.active
                      ? `Backlog on ${queue.data.alert.queues.join(", ")}`
                      : queue.data.workers.running > 0
                        ? "Running, nothing stuck"
                        : "No worker running"
                    : "Checking"}
                </span>
              </span>
            </Link>
          </li>
        )}
        {seeAdmin && (
          <li>
            <Link to="/settings/ai" className={chip}>
              <Wallet className="size-5 text-primary-text" aria-hidden="true" />
              <span>
                <span className="block font-semibold">AI budget</span>
                <span className="text-xs text-muted-foreground">
                  {ai.data
                    ? ai.data.usage.budgetUsd > 0
                      ? `$${ai.data.usage.spentUsd.toFixed(2)} of $${ai.data.usage.budgetUsd.toFixed(0)} this month`
                      : "No monthly cap set"
                    : "Checking"}
                </span>
              </span>
            </Link>
          </li>
        )}
      </ul>
    </section>
  );
}

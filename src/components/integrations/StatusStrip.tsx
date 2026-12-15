import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Plug } from "lucide-react";
import { api } from "@/lib/api";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";

interface Summary {
  total: number;
  ok: number;
  attention: number;
  off: number;
  notSetUp: number;
  broken: { id: string; name: string; status: string }[];
}

/** Home strip: how many connectors are fine and which ones need attention. Shown only to people who may see integrations. */
export function IntegrationStatusStrip() {
  const { data: session } = useSession();
  const allowed = !!session && can(session.user.roles, "integrations.view");
  const q = useQuery({
    queryKey: ["connectors-summary"],
    enabled: allowed,
    refetchInterval: 60_000,
    queryFn: () => api<Summary>("/connectors/summary"),
  });
  if (!allowed || !q.data) return null;
  const s = q.data;
  return (
    <section aria-label="Integrations status" className="mb-8">
      <Link
        to="/integrations"
        className="surface-card flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm hover:bg-muted/50"
      >
        <span className="flex items-center gap-2 font-semibold">
          <Plug className="size-4" aria-hidden="true" /> Integrations
        </span>
        <span className="text-success-text">{s.ok} connected</span>
        <span className={s.attention ? "font-semibold text-pole-text" : "text-muted-foreground"}>
          {s.attention} need attention
        </span>
        <span className="text-muted-foreground">{s.off} off</span>
        <span className="text-muted-foreground">{s.notSetUp} not set up</span>
        {s.broken.length > 0 && (
          <span className="text-pole-text">{s.broken.map((b) => b.name).join(", ")}</span>
        )}
      </Link>
    </section>
  );
}

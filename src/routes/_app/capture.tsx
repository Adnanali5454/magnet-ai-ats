import { createFileRoute } from "@tanstack/react-router";
import { Radar } from "lucide-react";
import { Suspense, lazy, useState } from "react";
import { EmptyState } from "@/components/shell/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

const Overview = lazy(() => import("@/components/capture/Overview"));
const Queue = lazy(() => import("@/components/capture/Queue"));
const Drafts = lazy(() => import("@/components/capture/Drafts"));
const Paste = lazy(() => import("@/components/capture/Paste"));
const Sheets = lazy(() => import("@/components/capture/Sheets"));
const Channels = lazy(() => import("@/components/capture/Channels"));

export const Route = createFileRoute("/_app/capture")({ component: CapturePage });

const TABS = [
  ["overview", "Health"],
  ["queue", "Retries and dead letters"],
  ["drafts", "Drafted replies"],
  ["paste", "Paste"],
  ["sheets", "Sheets"],
  ["channels", "Channels"],
] as const;

function CapturePage() {
  const { data: session } = useSession();
  const roles = session?.user.roles ?? [];
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("overview");
  if (session && !can(roles, "capture.view"))
    return (
      <EmptyState
        icon={Radar}
        title="Capture is not part of your role"
        description="Ask a Magnet Admin if you need to see it."
      />
    );
  const manage = can(roles, "capture.manage");
  return (
    <div>
      <PageHeader
        title="Capture"
        description="Every way a candidate can arrive: mail, Meta lead ads, WhatsApp, LinkedIn, pasted text and sheets. Each lead is written down first, so none is lost."
      />
      <div
        role="tablist"
        aria-label="Capture sections"
        className="mb-5 flex gap-1 overflow-x-auto rounded-xl bg-muted p-1"
      >
        {TABS.map(([k, label]) => (
          <button
            key={k}
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={cn(
              "whitespace-nowrap rounded-lg px-4 py-1.5 text-sm font-semibold",
              tab === k ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        {tab === "overview" && <Overview />}
        {tab === "queue" && <Queue canManage={manage} />}
        {tab === "drafts" && <Drafts canManage={manage} />}
        {tab === "paste" &&
          (manage || can(roles, "candidates.write") ? (
            <Paste />
          ) : (
            <p className="text-sm">Only recruiters can paste candidates.</p>
          ))}
        {tab === "sheets" && <Sheets canManage={manage} />}
        {tab === "channels" && <Channels canManage={manage} />}
      </Suspense>
    </div>
  );
}

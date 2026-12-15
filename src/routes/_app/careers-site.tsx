import { createFileRoute } from "@tanstack/react-router";
import { Suspense, lazy, useState } from "react";
import { PageHeader } from "@/components/shell/PageHeader";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

const PageTab = lazy(() => import("@/components/careers/admin/PageTab"));
const SettingsTab = lazy(() => import("@/components/careers/admin/SettingsTab"));
const JobsTab = lazy(() => import("@/components/careers/admin/JobsTab"));

export const Route = createFileRoute("/_app/careers-site")({ component: CareersSite });

const TABS = [
  ["page", "Page"],
  ["jobs", "Jobs on the site"],
  ["settings", "Settings"],
] as const;

function CareersSite() {
  const { data: session } = useSession();
  const roles = session?.user.roles ?? [];
  const allowed = can(roles, "careers.manage");
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("page");
  return (
    <div>
      <PageHeader
        title="Careers site"
        description="The public page where people see your jobs and apply. Edit it, preview it and publish it here."
        actions={
          <a
            className="text-sm font-semibold text-primary-text underline"
            href="/careers"
            target="_blank"
            rel="noreferrer"
          >
            Open the live site
          </a>
        }
      />
      {!allowed ? (
        <p className="rounded-xl bg-muted px-4 py-3 text-sm" role="note">
          Only a Magnet Admin or a Recruiter can change the careers site.
        </p>
      ) : (
        <>
          <div
            role="tablist"
            aria-label="Careers site sections"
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
            {tab === "page" && <PageTab canPublish={allowed} />}
            {tab === "jobs" && <JobsTab canEdit={allowed} />}
            {tab === "settings" && <SettingsTab canEdit={allowed} />}
          </Suspense>
        </>
      )}
    </div>
  );
}

import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { CollegesPane } from "@/components/campus/CollegesPane";
import { DrivesPane } from "@/components/campus/DrivesPane";
import { PrescreenPane } from "@/components/campus/PrescreenPane";
import { TabBar } from "@/components/campus/shared";
import { PageHeader } from "@/components/shell/PageHeader";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";

export const Route = createFileRoute("/_app/campus")({ component: CampusPage });

type Tab = "drives" | "colleges" | "prescreen";

function CampusPage() {
  const { data: session } = useSession();
  const roles = session?.user.roles ?? [];
  const [tab, setTab] = useState<Tab>("drives");
  const view = can(roles, "campus.view");
  return (
    <>
      <PageHeader
        title="Campus"
        description="Colleges, campus drives, bulk hiring tools and the AI pre-screen. A person decides every result."
      />
      {session && !view ? (
        <p className="surface-card p-5 text-sm text-muted-foreground">
          You do not have access to campus hiring. Ask a Magnet Admin.
        </p>
      ) : (
        <>
          <TabBar
            label="Campus sections"
            value={tab}
            onChange={setTab}
            tabs={[
              ["drives", "Drives"],
              ["colleges", "Colleges"],
              ["prescreen", "Pre-screens"],
            ]}
          />
          {tab === "drives" && <DrivesPane canManage={can(roles, "campus.manage")} />}
          {tab === "colleges" && <CollegesPane canManage={can(roles, "campus.manage")} />}
          {tab === "prescreen" && <PrescreenPane canManage={can(roles, "prescreen.manage")} />}
        </>
      )}
    </>
  );
}

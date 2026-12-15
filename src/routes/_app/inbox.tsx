import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { BulkPane } from "@/components/comms/BulkPane";
import { DeliveryPane } from "@/components/comms/DeliveryPane";
import { InboxPane } from "@/components/comms/InboxPane";
import { SequencesPane } from "@/components/comms/SequencesPane";
import { Tabs } from "@/components/comms/shared";
import { TemplatesPane } from "@/components/comms/TemplatesPane";
import { PageHeader } from "@/components/shell/PageHeader";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";

export const Route = createFileRoute("/_app/inbox")({ component: InboxPage });

type Tab = "inbox" | "templates" | "sequences" | "bulk" | "delivery";

function InboxPage() {
  const { data: session } = useSession();
  const [tab, setTab] = useState<Tab>("inbox");
  const allowed = !!session && can(session.user.roles, "comms.view");
  return (
    <>
      <PageHeader
        title="Inbox"
        description="Email, WhatsApp and SMS with candidates in one place. A person sends every message; opt-outs always win."
      />
      {session && !allowed ? (
        <p className="surface-card p-5 text-sm text-muted-foreground">
          You do not have access to messages. Ask a Magnet Admin.
        </p>
      ) : (
        <>
          <Tabs
            value={tab}
            onChange={setTab}
            tabs={[
              ["inbox", "Conversations"],
              ["templates", "Templates"],
              ["sequences", "Sequences"],
              ["bulk", "Bulk sends"],
              ["delivery", "Delivery and opt-outs"],
            ]}
          />
          {tab === "inbox" && <InboxPane />}
          {tab === "templates" && <TemplatesPane />}
          {tab === "sequences" && <SequencesPane />}
          {tab === "bulk" && <BulkPane />}
          {tab === "delivery" && <DeliveryPane />}
        </>
      )}
    </>
  );
}

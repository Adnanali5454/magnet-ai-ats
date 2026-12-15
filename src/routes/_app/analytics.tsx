import { createFileRoute } from "@tanstack/react-router";
import { AiUsage } from "@/components/analytics/AiUsage";
import { EmptyState } from "@/components/shell/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { BarChart3 } from "lucide-react";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";

export const Route = createFileRoute("/_app/analytics")({ component: AnalyticsPage });

function AnalyticsPage() {
  const { data: session } = useSession();
  const allowed = !!session?.user && can(session.user.roles, "ai.usage");
  return (
    <>
      <PageHeader
        title="Analytics"
        description="AI usage and cost today. Speed, quality and source reports arrive in a later phase."
      />
      <h2 className="mb-3 text-lg font-bold">AI usage</h2>
      {allowed ? (
        <AiUsage />
      ) : (
        <EmptyState
          icon={BarChart3}
          title="AI usage is for Magnet Admins"
          description="It shows what the AI costs, per task, day, person and job. Ask a Magnet Admin if you need a number. For hiring numbers, use Ask Magnet."
        />
      )}
    </>
  );
}

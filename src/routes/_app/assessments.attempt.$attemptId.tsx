import { createFileRoute } from "@tanstack/react-router";
import { AttemptReview } from "@/components/assessments/AttemptReview";
import { PageHeader } from "@/components/shell/PageHeader";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";

export const Route = createFileRoute("/_app/assessments/attempt/$attemptId")({ component: Page });

function Page() {
  const { attemptId } = Route.useParams();
  const { data: session } = useSession();
  const canGrade = can(session?.user.roles ?? [], "assessments.grade");
  return (
    <div>
      <PageHeader
        title="Review a test"
        description="Read the answers, check the AI suggestions against the quotes, and set the final scores yourself."
        crumbs={[
          { label: "Home", to: "/" },
          { label: "Assessments", to: "/assessments" },
          { label: "Review" },
        ]}
      />
      <AttemptReview id={attemptId} canGrade={canGrade} />
    </div>
  );
}

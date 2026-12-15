import { createFileRoute } from "@tanstack/react-router";
import { FeatureDetailPage } from "@/components/feature/FeatureDetailPage";

export const Route = createFileRoute("/_app/feature/$id")({ component: Page });

function Page() {
  const { id } = Route.useParams();
  return <FeatureDetailPage id={id} />;
}

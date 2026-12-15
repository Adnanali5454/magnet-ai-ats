import { createFileRoute } from "@tanstack/react-router";
import { HubPage } from "@/components/nav/HubPage";

/** Landing page of one area (Hiring, Talent, ...). Content comes from the registry in src/lib/hubs.ts. */
export const Route = createFileRoute("/_app/hub/$hub")({ component: HubRoute });

function HubRoute() {
  const { hub } = Route.useParams();
  return <HubPage hubId={hub} />;
}

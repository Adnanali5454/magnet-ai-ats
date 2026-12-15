import { createFileRoute } from "@tanstack/react-router";
import { DecisionPage } from "@/components/offers/DecisionPage";

/** Teams approve / reject link. The link alone decides nothing: the approver signs in and confirms. */
export const Route = createFileRoute("/d/$token")({
  head: () => ({
    meta: [
      { title: "Offer approval" },
      { name: "robots", content: "noindex, nofollow" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: Page,
});
function Page() {
  const { token } = Route.useParams();
  return <DecisionPage token={token} />;
}

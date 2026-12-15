import { createFileRoute } from "@tanstack/react-router";
import { EmployerForm } from "@/components/verification/EmployerForm";

/** Employer reply form. The link is the key; it works once. */
export const Route = createFileRoute("/v/$token")({
  head: () => ({
    meta: [
      { title: "Employment check" },
      { name: "robots", content: "noindex, nofollow" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: Page,
});
function Page() {
  const { token } = Route.useParams();
  return <EmployerForm token={token} />;
}

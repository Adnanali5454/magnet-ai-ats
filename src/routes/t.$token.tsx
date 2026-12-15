import { createFileRoute } from "@tanstack/react-router";
import { TestRunner } from "@/components/assessments/test/TestRunner";

/** Public candidate test page: the link is the key. No staff shell, no login, not indexed. */
export const Route = createFileRoute("/t/$token")({
  head: () => ({
    meta: [
      { title: "Your test" },
      { name: "robots", content: "noindex, nofollow" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: TestPage,
});

function TestPage() {
  const { token } = Route.useParams();
  return <TestRunner token={token} />;
}

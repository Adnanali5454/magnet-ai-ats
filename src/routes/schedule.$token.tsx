import { createFileRoute } from "@tanstack/react-router";
import { SchedulePage } from "@/components/interviews/SchedulePage";

/** Candidate self-scheduling: public, no login, the token in the path is the key. */
export const Route = createFileRoute("/schedule/$token")({
  head: () => ({
    meta: [{ title: "Your interview" }, { name: "robots", content: "noindex, nofollow" }],
  }),
  component: function SchedulePageRoute() {
    const { token } = Route.useParams();
    return <SchedulePage token={token} />;
  },
});

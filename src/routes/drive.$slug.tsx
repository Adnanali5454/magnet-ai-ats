import { createFileRoute } from "@tanstack/react-router";
import { PublicDrivePage } from "@/components/campus/PublicDrivePage";

/** The public drive page and registration form (the microsite generated from the job). */
export const Route = createFileRoute("/drive/$slug")({
  head: () => ({ meta: [{ title: "Campus drive" }] }),
  component: function DriveRoute() {
    const { slug } = Route.useParams();
    return <PublicDrivePage slug={slug} />;
  },
});

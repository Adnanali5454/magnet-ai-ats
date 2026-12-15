import { createFileRoute } from "@tanstack/react-router";
import { TpoPortal } from "@/components/campus/TpoPortal";

/** The placement officer's portal, opened by a magic link. Scoped to one college. */
export const Route = createFileRoute("/tpo/$token")({
  head: () => ({
    meta: [{ title: "Placement portal" }, { name: "robots", content: "noindex, nofollow" }],
  }),
  component: function TpoRoute() {
    const { token } = Route.useParams();
    return <TpoPortal token={token} />;
  },
});

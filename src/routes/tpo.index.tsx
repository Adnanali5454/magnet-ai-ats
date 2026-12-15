import { createFileRoute } from "@tanstack/react-router";
import { TpoRequest } from "@/components/campus/TpoPortal";

/** Asks for a placement portal link by email. */
export const Route = createFileRoute("/tpo/")({
  head: () => ({
    meta: [{ title: "Placement portal" }, { name: "robots", content: "noindex, nofollow" }],
  }),
  component: TpoRequest,
});

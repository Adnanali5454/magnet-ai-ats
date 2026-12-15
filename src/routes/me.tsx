import { createFileRoute } from "@tanstack/react-router";
import { Portal } from "@/components/portal/Portal";

/** Candidate portal. Magic link sign in; the page is the candidate's own view. Not indexed. */
export const Route = createFileRoute("/me")({
  head: () => ({
    meta: [
      { title: "Your application" },
      { name: "robots", content: "noindex, nofollow" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: Portal,
});

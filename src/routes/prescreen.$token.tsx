import { createFileRoute } from "@tanstack/react-router";
import { VoicePrescreenPage } from "@/components/campus/VoicePrescreenPage";

/** The candidate's voice pre-screen page: consent and the recording notice, then the call. */
export const Route = createFileRoute("/prescreen/$token")({
  head: () => ({
    meta: [{ title: "Voice chat" }, { name: "robots", content: "noindex, nofollow" }],
  }),
  component: function PrescreenRoute() {
    const { token } = Route.useParams();
    return <VoicePrescreenPage token={token} />;
  },
});

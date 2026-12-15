import { createFileRoute } from "@tanstack/react-router";
import { CheckinPage } from "@/components/interviews/CheckinPage";

/** Walk-in drive check-in (the QR code opens this page): token number plus the last 4 digits of the phone. */
export const Route = createFileRoute("/checkin/$token")({
  head: () => ({ meta: [{ title: "Check in" }, { name: "robots", content: "noindex, nofollow" }] }),
  component: function CheckinRoute() {
    const { token } = Route.useParams();
    return <CheckinPage token={token} />;
  },
});

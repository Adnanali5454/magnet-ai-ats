import { createFileRoute } from "@tanstack/react-router";
import { ComingSoon } from "@/components/shell/ComingSoon";

export const Route = createFileRoute("/_app/automations")({
  component: () => <ComingSoon feature="automations" />,
});

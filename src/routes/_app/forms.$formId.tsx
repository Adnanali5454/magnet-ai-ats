import { createFileRoute } from "@tanstack/react-router";
import { Studio, type StudioTab } from "@/components/forms/studio/Studio";

const TABS = ["build", "design", "settings", "share", "responses", "insights"] as const;

export const Route = createFileRoute("/_app/forms/$formId")({
  validateSearch: (s: Record<string, unknown>) => ({
    tab: (TABS as readonly string[]).includes(String(s.tab))
      ? (s.tab as StudioTab)
      : ("build" as StudioTab),
  }),
  component: FormStudioPage,
});

function FormStudioPage() {
  const { formId } = Route.useParams();
  const { tab } = Route.useSearch();
  return <Studio formId={formId} tab={tab} />;
}

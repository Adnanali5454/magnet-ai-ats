import { Link } from "@tanstack/react-router";
import { Home } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { featureById, hubById } from "@/lib/hubs";
import { EmptyState } from "./EmptyState";
import { PageHeader } from "./PageHeader";

/**
 * Honest placeholder for a feature whose status is "soon" in the registry (src/lib/hubs.ts). The text is the feature's own
 * description and journey, so it says what to do today instead.
 */
/** `page` is the old prop name and is kept so older routes keep working. */
export function ComingSoon({ feature, page }: { feature?: string; page?: string }) {
  const f = featureById(feature ?? page ?? "");
  if (!f) return null;
  const hub = hubById(f.hub);
  return (
    <>
      <PageHeader title={f.label} description={f.description} />
      <EmptyState
        icon={f.icon}
        badge={<Badge>Coming in {f.phase ?? "a later phase"}</Badge>}
        title={`${f.label} is on its way`}
        description={`This page is not built yet. Until then, here is what to do today:`}
        bullets={f.journey.map((s) => `${s.title}: ${s.what}`)}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button asChild variant="outline">
              <Link to="/hub/$hub" params={{ hub: f.hub }}>
                Back to {hub?.label ?? "the area"}
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link to="/">
                <Home /> Home
              </Link>
            </Button>
          </div>
        }
      />
    </>
  );
}

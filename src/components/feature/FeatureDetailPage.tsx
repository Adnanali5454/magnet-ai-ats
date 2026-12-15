import { Search } from "lucide-react";
import { EmptyState } from "@/components/shell/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { featureById, hubById } from "@/lib/hubs";
import { FeatureDetailBody } from "./FeatureDetailBody";

/** /feature/$id: the full detail view of one feature, generated from the registry. */
export function FeatureDetailPage({ id }: { id: string }) {
  const f = featureById(id);
  if (!f) {
    return (
      <>
        <PageHeader
          title="Not found"
          description="There is no feature with that name."
          crumbs={[
            { label: "Home", to: "/" },
            { label: "Map", to: "/map" },
            { label: "Not found" },
          ]}
        />
        <EmptyState
          icon={Search}
          title="No such feature"
          description="Open the map to find what you need, or press Ctrl K."
        />
      </>
    );
  }
  const hub = hubById(f.hub);
  return (
    <>
      <PageHeader
        title={f.verb}
        description={`How ${f.label} works, step by step.`}
        crumbs={[
          { label: "Home", to: "/" },
          { label: "Map", to: "/map" },
          ...(hub ? [{ label: hub.label, to: `/hub/${hub.id}` }] : []),
          { label: f.label },
        ]}
      />
      <FeatureDetailBody feature={f} />
    </>
  );
}

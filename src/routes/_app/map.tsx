import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { Skeleton } from "@/components/ui/skeleton";

const MapPage = lazy(() => import("@/components/map/MapPage"));

/** The interactive map of everything the person can do in Magnet. Loaded on demand. */
export const Route = createFileRoute("/_app/map")({
  validateSearch: (s: Record<string, unknown>): { tab?: "journeys"; hub?: string } => ({
    ...(s.tab === "journeys" ? { tab: "journeys" as const } : {}),
    ...(typeof s.hub === "string" ? { hub: s.hub } : {}),
  }),
  component: () => (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <MapPage />
    </Suspense>
  ),
});

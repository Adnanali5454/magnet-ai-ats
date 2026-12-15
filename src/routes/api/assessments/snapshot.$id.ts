import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/assessments/snapshot/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }: { request: Request; params: { id: string } }) => {
        const { assessmentSnapshot } = await import("@/server/api/assessments-http");
        return assessmentSnapshot(request, params.id);
      },
    },
  },
});

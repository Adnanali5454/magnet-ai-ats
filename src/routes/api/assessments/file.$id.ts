import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/assessments/file/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }: { request: Request; params: { id: string } }) => {
        const { assessmentFile } = await import("@/server/api/assessments-http");
        return assessmentFile(request, params.id);
      },
    },
  },
});

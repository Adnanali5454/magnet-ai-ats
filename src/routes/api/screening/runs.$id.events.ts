import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/screening/runs/$id/events")({
  server: {
    handlers: {
      GET: async ({ request, params }: { request: Request; params: { id: string } }) => {
        const { runEvents } = await import("@/server/api/screening-http");
        return runEvents(request, params.id);
      },
    },
  },
});

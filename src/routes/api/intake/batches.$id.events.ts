import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/intake/batches/$id/events")({
  server: {
    handlers: {
      GET: async ({ request, params }: { request: Request; params: { id: string } }) => {
        const { batchEvents } = await import("@/server/api/intake-http");
        return batchEvents(request, params.id);
      },
    },
  },
});

import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/j/$slug")({
  server: {
    handlers: {
      GET: async ({ request, params }: { request: Request; params: { slug: string } }) => {
        const m = await import("@/server/api/careers-http");
        return m.jobRedirect(request, params.slug);
      },
    },
  },
});

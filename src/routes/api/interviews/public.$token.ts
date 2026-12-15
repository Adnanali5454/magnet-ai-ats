import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/interviews/public/$token")({
  server: {
    handlers: {
      GET: async ({ request, params }: { request: Request; params: { token: string } }) => {
        const m = await import("@/server/api/interviews-public-http");
        return m.scheduleInfo(request, params.token);
      },
    },
  },
});

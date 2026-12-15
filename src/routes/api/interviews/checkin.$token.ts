import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/interviews/checkin/$token")({
  server: {
    handlers: {
      GET: async ({ request, params }: { request: Request; params: { token: string } }) => {
        const m = await import("@/server/api/interviews-public-http");
        return m.checkinInfo(request, params.token);
      },
      POST: async ({ request, params }: { request: Request; params: { token: string } }) => {
        const m = await import("@/server/api/interviews-public-http");
        return m.checkinSubmit(request, params.token);
      },
    },
  },
});

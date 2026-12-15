import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/interviews/public/$token/room-consent")({
  server: {
    handlers: {
      POST: async ({ request, params }: { request: Request; params: { token: string } }) => {
        const m = await import("@/server/api/interviews-public-http");
        return m.scheduleRoomConsent(request, params.token);
      },
    },
  },
});

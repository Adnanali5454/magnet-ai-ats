import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/auth/callback/microsoft")({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const { microsoftCallback } = await import("@/server/api/auth-handlers");
        return microsoftCallback(request);
      },
    },
  },
});

import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/auth/microsoft")({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const { microsoftStart } = await import("@/server/api/auth-handlers");
        return microsoftStart(request);
      },
    },
  },
});

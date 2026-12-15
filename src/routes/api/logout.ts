import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/logout")({
  server: {
    handlers: {
      POST: async ({ request }: { request: Request }) => {
        const { logout } = await import("@/server/api/handlers");
        return logout(request);
      },
    },
  },
});

import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/dev-login")({
  server: {
    handlers: {
      POST: async ({ request }: { request: Request }) => {
        const { devLogin } = await import("@/server/api/handlers");
        return devLogin(request);
      },
    },
  },
});

import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/home")({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const { home } = await import("@/server/api/handlers");
        return home(request);
      },
    },
  },
});

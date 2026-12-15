import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/session")({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const { session } = await import("@/server/api/handlers");
        return session(request);
      },
    },
  },
});

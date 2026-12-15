import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/candidate/logout")({
  server: {
    handlers: {
      POST: async ({ request }: { request: Request }) => {
        const { candidateLogout } = await import("@/server/api/candidate-handlers");
        return candidateLogout(request);
      },
    },
  },
});

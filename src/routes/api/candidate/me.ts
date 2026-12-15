import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/candidate/me")({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const { candidateMe } = await import("@/server/api/candidate-handlers");
        return candidateMe(request);
      },
    },
  },
});

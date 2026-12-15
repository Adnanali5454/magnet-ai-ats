import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/candidate/login-link")({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const { candidateLoginLink } = await import("@/server/api/candidate-handlers");
        return candidateLoginLink(request);
      },
    },
  },
});

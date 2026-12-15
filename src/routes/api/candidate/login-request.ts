import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/candidate/login-request")({
  server: {
    handlers: {
      POST: async ({ request }: { request: Request }) => {
        const { candidateLoginRequest } = await import("@/server/api/candidate-handlers");
        return candidateLoginRequest(request);
      },
    },
  },
});

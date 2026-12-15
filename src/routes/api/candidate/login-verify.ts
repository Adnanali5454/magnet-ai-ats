import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/candidate/login-verify")({
  server: {
    handlers: {
      POST: async ({ request }: { request: Request }) => {
        const { candidateLoginVerify } = await import("@/server/api/candidate-handlers");
        return candidateLoginVerify(request);
      },
    },
  },
});

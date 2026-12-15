import { createFileRoute } from "@tanstack/react-router";

/** Employer reply form API: token scoped, answers once. */
export const Route = createFileRoute("/api/verify/$token")({
  server: {
    handlers: {
      ANY: async ({ request, params }: { request: Request; params: { token: string } }) => {
        const { handleVerifyApi } = await import("@/server/api/p4-http");
        return handleVerifyApi(request, params.token);
      },
    },
  },
});

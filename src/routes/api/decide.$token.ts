import { createFileRoute } from "@tanstack/react-router";

/** Teams approve / reject links: GET describes (no pay), POST decides for a signed-in approver. */
export const Route = createFileRoute("/api/decide/$token")({
  server: {
    handlers: {
      ANY: async ({ request, params }: { request: Request; params: { token: string } }) => {
        const { handleDecideApi } = await import("@/server/api/p4-http");
        return handleDecideApi(request, params.token);
      },
    },
  },
});

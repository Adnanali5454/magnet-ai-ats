import { createFileRoute } from "@tanstack/react-router";

/** Public inbound webhook receiver: POST /hooks/in/<token>. The token is the capability; rate limited per token. */
export const Route = createFileRoute("/hooks/in/$token")({
  server: {
    handlers: {
      POST: async ({ request, params }: { request: Request; params: { token: string } }) => {
        const { handleInboundRequest } = await import("@/server/webhooks/http");
        return handleInboundRequest(request, params.token);
      },
    },
  },
});

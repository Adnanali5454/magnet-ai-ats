import { createFileRoute } from "@tanstack/react-router";

/** Background check vendors that call back. The vendor adapter verifies the request. */
export const Route = createFileRoute("/api/hooks/bgv/$vendor")({
  server: {
    handlers: {
      ANY: async ({ request, params }: { request: Request; params: { vendor: string } }) => {
        const { handleBgvWebhook } = await import("@/server/api/p4-http");
        return handleBgvWebhook(request, params.vendor);
      },
    },
  },
});

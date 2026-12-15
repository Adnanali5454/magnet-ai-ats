import { createFileRoute } from "@tanstack/react-router";

/**
 * Capture webhooks: /api/hooks/capture/meta (Meta Lead Ads), /whatsapp (Gupshup inbound), /mailbox (Microsoft Graph or Gmail push).
 * Each channel checks its own proof (signature, verify token, secret token) in src/server/capture/http.ts.
 */
export const Route = createFileRoute("/api/hooks/capture/$channel")({
  server: {
    handlers: {
      ANY: async ({ request, params }: { request: Request; params: { channel: string } }) => {
        const { handleCaptureHook } = await import("@/server/capture/http");
        return handleCaptureHook(request, params.channel);
      },
    },
  },
});

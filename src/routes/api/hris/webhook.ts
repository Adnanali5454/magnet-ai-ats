import { createFileRoute } from "@tanstack/react-router";

/** Events from HRIS (signature.*, onboarding.*, employee.created). Standard Webhooks signature required. */
export const Route = createFileRoute("/api/hris/webhook")({
  server: {
    handlers: {
      ANY: async ({ request }: { request: Request }) => {
        const { handleHrisWebhook } = await import("@/server/api/p4-http");
        return handleHrisWebhook(request);
      },
    },
  },
});

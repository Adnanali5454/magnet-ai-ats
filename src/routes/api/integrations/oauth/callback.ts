import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/integrations/oauth/callback")({
  server: {
    handlers: {
      ANY: async ({ request }: { request: Request }) => {
        const { handleAdminApi } = await import("@/server/api/integrations");
        return handleAdminApi(request);
      },
    },
  },
});

import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/settings-signin-org")({
  server: {
    handlers: {
      POST: async ({ request }: { request: Request }) => {
        const { refreshOrg } = await import("@/server/api/auth-handlers");
        return refreshOrg(request);
      },
    },
  },
});

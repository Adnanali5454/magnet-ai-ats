import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/settings-signin-test")({
  server: {
    handlers: {
      POST: async ({ request }: { request: Request }) => {
        const { testBridge } = await import("@/server/api/auth-handlers");
        return testBridge(request);
      },
    },
  },
});

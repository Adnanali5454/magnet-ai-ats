import { createFileRoute } from "@tanstack/react-router";

/** The web app's door to the same resources as /api/v1, authenticated by the sign-in cookie (see rest/router.ts handleAppApi). */
export const Route = createFileRoute("/api/app/$")({
  server: {
    handlers: {
      ANY: async ({ request }: { request: Request }) => {
        const { handleAppApi } = await import("@/server/rest/router");
        return handleAppApi(request);
      },
    },
  },
});

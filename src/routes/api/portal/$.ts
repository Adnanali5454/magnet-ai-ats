import { createFileRoute } from "@tanstack/react-router";

/** Candidate portal API, signed in with the candidate cookie. See server/api/portal-http.ts. */
export const Route = createFileRoute("/api/portal/$")({
  server: {
    handlers: {
      ANY: async ({ request }: { request: Request }) => {
        const { handlePortalApi } = await import("@/server/api/portal-http");
        return handlePortalApi(request);
      },
    },
  },
});

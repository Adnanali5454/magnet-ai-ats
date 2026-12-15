import { createFileRoute } from "@tanstack/react-router";

/** Public candidate test API, scoped by the invite token in the path. Rate limited; see server/api/assessments-http.ts. */
export const Route = createFileRoute("/api/t/$")({
  server: {
    handlers: {
      ANY: async ({ request }: { request: Request }) => {
        const { handleTestApi } = await import("@/server/api/assessments-http");
        return handleTestApi(request);
      },
    },
  },
});

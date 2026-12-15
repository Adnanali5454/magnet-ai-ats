import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/v1/$")({
  server: {
    handlers: {
      ANY: async ({ request }: { request: Request }) => {
        const { handleApiV1 } = await import("@/server/rest/router");
        return handleApiV1(request);
      },
    },
  },
});

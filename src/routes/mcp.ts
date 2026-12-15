import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/mcp")({
  server: {
    handlers: {
      ANY: async ({ request }: { request: Request }) => {
        const { handleMcpRequest } = await import("@/server/mcp/http");
        return handleMcpRequest(request);
      },
    },
  },
});

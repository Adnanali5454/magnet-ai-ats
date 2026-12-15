import { createFileRoute } from "@tanstack/react-router";

/** Discovery stub: Magnet's MCP accepts API keys today; OAuth 2.1 with dynamic client registration arrives in a later phase. */
export const Route = createFileRoute("/.well-known/oauth-protected-resource")({
  server: {
    handlers: { GET: async () => (await import("@/server/mcp/http")).handleProtectedResource() },
  },
});

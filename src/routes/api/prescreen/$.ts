import { createFileRoute } from "@tanstack/react-router";

/** Public doors of the voice pre-screen: the candidate's consent page, and the agent worker's transcript post (bearer secret). */
async function handle({ request, params }: { request: Request; params: { _splat?: string } }) {
  const { prescreenPublic } = await import("@/server/api/prescreen-http");
  return prescreenPublic(request, params._splat ?? "");
}

export const Route = createFileRoute("/api/prescreen/$")({
  server: { handlers: { GET: handle, POST: handle } },
});

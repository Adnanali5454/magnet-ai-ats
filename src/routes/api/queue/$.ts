import { createFileRoute } from "@tanstack/react-router";

async function handle({ request, params }: { request: Request; params: { _splat?: string } }) {
  const { queueApi } = await import("@/server/api/platform-handlers");
  return queueApi(request, params._splat ?? "");
}

export const Route = createFileRoute("/api/queue/$")({
  server: { handlers: { GET: handle, POST: handle, PUT: handle } },
});

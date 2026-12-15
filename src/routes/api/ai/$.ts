import { createFileRoute } from "@tanstack/react-router";

async function handle({ request, params }: { request: Request; params: { _splat?: string } }) {
  const { aiApi } = await import("@/server/api/platform-handlers");
  return aiApi(request, params._splat ?? "");
}

export const Route = createFileRoute("/api/ai/$")({
  server: { handlers: { GET: handle, POST: handle, PUT: handle } },
});

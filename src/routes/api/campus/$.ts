import { createFileRoute } from "@tanstack/react-router";

/** Public doors of campus hiring: the drive page and its registration form, and the TPO portal (the link token in the path is the key). */
async function handle({ request, params }: { request: Request; params: { _splat?: string } }) {
  const { campusPublic } = await import("@/server/api/campus-http");
  return campusPublic(request, params._splat ?? "");
}

export const Route = createFileRoute("/api/campus/$")({
  server: { handlers: { GET: handle, POST: handle } },
});

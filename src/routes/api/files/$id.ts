import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/files/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }: { request: Request; params: { id: string } }) => {
        const { candidateFile } = await import("@/server/api/ats-files");
        return candidateFile(request, params.id);
      },
    },
  },
});

import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/intake/file")({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const { signedFile } = await import("@/server/api/intake-http");
        return signedFile(request);
      },
    },
  },
});

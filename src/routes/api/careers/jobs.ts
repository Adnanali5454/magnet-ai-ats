import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/careers/jobs")({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const m = await import("@/server/api/careers-http");
        return m.careersJobs(request);
      },
    },
  },
});

import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/careers/parse")({
  server: {
    handlers: {
      POST: async ({ request }: { request: Request }) => {
        const m = await import("@/server/api/careers-http");
        return m.careersParse(request);
      },
    },
  },
});

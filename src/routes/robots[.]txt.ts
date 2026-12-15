import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/robots.txt")({
  server: {
    handlers: {
      GET: async () => {
        const m = await import("@/server/api/careers-http");
        return m.robots();
      },
    },
  },
});

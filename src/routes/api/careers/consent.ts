import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/careers/consent")({
  server: {
    handlers: {
      GET: async () => {
        const m = await import("@/server/api/careers-http");
        return m.consentInfo();
      },
    },
  },
});

import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/login-info")({
  server: {
    handlers: {
      GET: async () => {
        const { loginInfo } = await import("@/server/api/handlers");
        return loginInfo();
      },
    },
  },
});

import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/settings-signin")({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const { signinSettings } = await import("@/server/api/auth-handlers");
        return signinSettings(request);
      },
      PUT: async ({ request }: { request: Request }) => {
        const { saveSigninSettings } = await import("@/server/api/auth-handlers");
        return saveSigninSettings(request);
      },
    },
  },
});

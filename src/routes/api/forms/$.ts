import { createFileRoute } from "@tanstack/react-router";

/** Public doors of Magnet Forms (/api/forms/public/<slug>/save, submit, upload, slots, resume). */
export const Route = createFileRoute("/api/forms/$")({
  server: {
    handlers: {
      ANY: async ({ request }: { request: Request }) => {
        const m = await import("@/server/api/forms-http");
        return m.formsPublic(request);
      },
    },
  },
});

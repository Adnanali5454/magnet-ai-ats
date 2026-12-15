import { createFileRoute } from "@tanstack/react-router";

/** Public receiver for messaging providers: POST /hooks/comms/<workspace>/<provider>/<token>. The token is the capability; rate limited. */
export const Route = createFileRoute("/hooks/comms/$workspaceId/$provider/$token")({
  server: {
    handlers: {
      POST: async ({
        request,
        params,
      }: {
        request: Request;
        params: { workspaceId: string; provider: string; token: string };
      }) => {
        const { handleCommsHook } = await import("@/server/comms/hook");
        return handleCommsHook(request, params.workspaceId, params.provider, params.token);
      },
    },
  },
});

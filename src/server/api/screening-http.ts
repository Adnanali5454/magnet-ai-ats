/** Live progress of a scoring run as server-sent events: GET /api/screening/runs/:id/events (sign-in cookie). */
import { getDb } from "../db/client";
import { actorFromAuth } from "../ats/actor";
import { AtsError } from "../ats/ctx";
import { getRun } from "../screening/runs";
import { currentUser, json } from "./http";

const enc = new TextEncoder();

export async function runEvents(request: Request, runId: string): Promise<Response> {
  const user = await currentUser(request);
  if (!user) return json({ error: "Please sign in" }, { status: 401 });
  const actor = actorFromAuth(
    getDb(),
    {
      keyId: "session",
      keyName: "web",
      workspaceId: user.workspaceId,
      scopes: ["read"],
      rateLimitPerMin: 600,
      user,
    },
    "web",
  );
  try {
    await getRun(actor, runId);
  } catch (e) {
    if (e instanceof AtsError) return json({ error: e.message }, { status: e.status });
    throw e;
  }
  let stopped = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) =>
        controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      request.signal.addEventListener("abort", () => (stopped = true));
      controller.enqueue(enc.encode("retry: 3000\n\n"));
      const started = Date.now();
      let last = "";
      while (!stopped && Date.now() - started < 30 * 60_000) {
        try {
          const p = await getRun(actor, runId);
          const sig = JSON.stringify([p.done, p.failed, p.skipped, p.status]);
          if (sig !== last) {
            send("progress", p);
            last = sig;
          }
          if (p.status !== "running") {
            send("done", p);
            break;
          }
        } catch {
          send("error", { error: "Could not read progress" });
          break;
        }
        await new Promise((r) => setTimeout(r, 700));
      }
      try {
        controller.close();
      } catch {
        /* already closed */
      }
    },
    cancel() {
      stopped = true;
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}

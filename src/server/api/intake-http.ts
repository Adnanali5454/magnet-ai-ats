/** HTTP doors for intake that are not plain JSON: the live progress stream (server-sent events) and short-lived signed file links. */
import { getDb } from "../db/client";
import { actorFromAuth } from "../ats/actor";
import { AtsError } from "../ats/ctx";
import { progress } from "../intake/batches";
import { getStorage, verifyLocalUrl } from "../intake/storage";
import { currentUser, json } from "./http";

const enc = new TextEncoder();

/** GET /api/intake/batches/:id/events. Sends `progress` events (counts plus changed items) about once a second, `done` when nothing is left. */
export async function batchEvents(request: Request, batchId: string): Promise<Response> {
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
    await progress(actor, batchId); // authorisation and existence check before the stream starts
  } catch (e) {
    if (e instanceof AtsError) return json({ error: e.message }, { status: e.status });
    throw e;
  }
  let since: string | undefined = new URL(request.url).searchParams.get("since") ?? undefined;
  let stopped = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) =>
        controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      const started = Date.now();
      let doneTicks = 0;
      let lastBeat = Date.now();
      request.signal.addEventListener("abort", () => (stopped = true));
      controller.enqueue(enc.encode("retry: 3000\n\n"));
      while (!stopped && Date.now() - started < 30 * 60_000) {
        try {
          const p = await progress(actor, batchId, since);
          if (p.items.length || !since) {
            send("progress", p);
            since = p.as_of;
            lastBeat = Date.now();
          } else if (Date.now() - lastBeat > 15_000) {
            controller.enqueue(enc.encode(": keep-alive\n\n"));
            lastBeat = Date.now();
          }
          if (p.done) {
            doneTicks++;
            if (doneTicks >= 2) {
              send("done", { counts: p.counts });
              break;
            }
          } else doneTicks = 0;
        } catch {
          send("error", {
            message: "Lost the connection to the progress feed. Reload the page to continue.",
          });
          break;
        }
        await new Promise((r) => setTimeout(r, 1000));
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

/** GET /api/intake/file?key&exp&sig: serves an original file for a few minutes. The link is made by the server for people who may see the file. */
export async function signedFile(request: Request): Promise<Response> {
  const v = verifyLocalUrl(new URL(request.url).searchParams);
  if (!v) return json({ error: "This link has expired" }, { status: 403 });
  try {
    const bytes = await getStorage().get(v.key);
    const pdf = v.contentType === "application/pdf";
    return new Response(new Uint8Array(bytes), {
      headers: {
        "content-type": pdf ? "application/pdf" : "application/octet-stream",
        "content-disposition": `${pdf ? "inline" : "attachment"}; filename="${(v.filename || "file").replace(/[^\w.\- ]/g, "_")}"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox",
      },
    });
  } catch {
    return json({ error: "File not found" }, { status: 404 });
  }
}

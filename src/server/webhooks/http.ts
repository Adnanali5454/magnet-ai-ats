import { getDb } from "../db/client";
import { log, requestIdFrom, withRequestId } from "../log";
import { rateLimit } from "../rest/limits";
import { MAX_BODY, receive } from "./inbound";

/** Request -> Response for /hooks/in/<token>: size cap, per-token rate limit (120 a minute), then inbound.receive. */
export async function handleInboundRequest(request: Request, token: string): Promise<Response> {
  const requestId = requestIdFrom(request);
  return withRequestId(requestId, async () => {
    const h = {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-request-id": requestId,
    };
    const rl = rateLimit(`hook:${token.slice(0, 12)}`, 120);
    if (!rl.ok)
      return new Response(JSON.stringify({ error: "Too many requests" }), {
        status: 429,
        headers: { ...h, "retry-after": String(rl.resetSec) },
      });
    const len = Number(request.headers.get("content-length") ?? 0);
    if (len > MAX_BODY)
      return new Response(JSON.stringify({ error: "Payload too large" }), {
        status: 413,
        headers: h,
      });
    const raw = await request.text();
    const r = await receive(getDb(), token, raw, request.headers);
    log.info("inbound webhook", { status: r.status });
    return new Response(JSON.stringify(r.body), { status: r.status, headers: h });
  });
}

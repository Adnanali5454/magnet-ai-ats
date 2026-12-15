import { getDb } from "../db/client";
import { actorFromAuth } from "../ats/actor";
import { readFile } from "../ats/candidates";
import { AtsError } from "../ats/ctx";
import { rateLimit } from "../rest/limits";
import { currentUser, json } from "./http";

/** Streams a candidate file to the signed-in person who may see it (resume viewer). Never cached, never sniffed, never run as a page. */
export async function candidateFile(request: Request, id: string): Promise<Response> {
  const user = await currentUser(request);
  if (!user) return json({ error: "Please sign in" }, { status: 401 });
  const rl = rateLimit(`file:${user.id}`, 120);
  if (!rl.ok)
    return json(
      { error: "Too many file requests: wait a minute" },
      { status: 429, headers: { "retry-after": String(rl.resetSec) } },
    );
  try {
    const actor = actorFromAuth(
      getDb(),
      {
        keyId: `session:${user.id}`,
        keyName: "web",
        workspaceId: user.workspaceId,
        scopes: ["read"],
        rateLimitPerMin: 600,
        user,
      },
      "web",
    );
    const f = await readFile(actor, id);
    if (!f.content) return json({ error: "This file has no stored copy yet" }, { status: 404 });
    const mime = f.mime === "application/pdf" ? "application/pdf" : "application/octet-stream";
    return new Response(new Uint8Array(f.content), {
      headers: {
        "content-type": mime,
        "content-disposition": `inline; filename="${f.originalName.replace(/[^\w.\- ]/g, "_")}"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox",
      },
    });
  } catch (e) {
    if (e instanceof AtsError) return json({ error: e.message }, { status: e.status });
    throw e;
  }
}

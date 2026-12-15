/**
 * HTTP door of the candidate portal: /api/portal/*. Signed in with the candidate cookie (magic link), nothing else. Writes need the same origin.
 * Public-facing, so every route is rate limited per person and per network, answers are plain sentences, and nothing internal is returned.
 */
import { eq } from "drizzle-orm";
import { getDb } from "../db/client";
import { workspaces } from "../db/schema";
import { hit } from "../careers/guards";
import { CANDIDATE_COOKIE, verifyCandidateToken } from "../security/candidate-session";
import { readCookie } from "../security/session";
import { INTERNAL_WORKSPACE_SLUG } from "../services/bootstrap";
import { DocError, uploadDocument } from "../verification/documents";
import {
  PortalError,
  consentsFor,
  documentsFor,
  messagesFor,
  myData,
  offerDetail,
  offersFor,
  portalWho,
  requestMyData,
  respondToOffer,
  sendMessage,
  setConsent,
  summary,
  upcomingInterviews,
} from "../portal/service";
import { clientIp, json, sameOrigin } from "./http";

const HEADERS = {
  "cache-control": "no-store",
  "x-robots-tag": "noindex, nofollow",
  "referrer-policy": "no-referrer",
};
const out = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  json(body, { status, headers: { ...HEADERS, ...extra } });
const MAX_UPLOAD = 20 * 1024 * 1024;

async function body(request: Request, max = 20_000): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > max) throw new PortalError(413, "That is too large");
  if (!text) return {};
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    throw new PortalError(400, "That request could not be read");
  }
}

export async function handlePortalApi(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const parts = url.pathname
    .replace(/^\/api\/portal\/?/, "")
    .split("/")
    .filter(Boolean);
  const [resource, id, action] = parts;
  const ip = clientIp(request) ?? "unknown";
  const session = verifyCandidateToken(readCookie(request.headers.get("cookie"), CANDIDATE_COOKIE));
  if (!session) return out({ error: "Please sign in with the link we email you." }, 401);
  if (!hit(`portal:ip:${ip}`, 600, 60_000) || !hit(`portal:me:${session.sub}`, 240, 60_000))
    return out({ error: "Too many requests. Please wait a moment." }, 429, { "retry-after": "30" });
  if (request.method !== "GET" && !sameOrigin(request))
    return out({ error: "Request origin not allowed" }, 403);
  const db = getDb();
  const [ws] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.slug, INTERNAL_WORKSPACE_SLUG));
  if (!ws) return out({ error: "Not ready" }, 503);
  const w = await portalWho(db, ws.id, session.sub);
  const m = request.method;
  try {
    if (resource === "summary" && m === "GET") return out(await summary(w));
    if (resource === "interviews" && m === "GET") return out(await upcomingInterviews(w));
    if (resource === "documents" && m === "GET" && !id) return out(await documentsFor(w));
    if (resource === "documents" && id && m === "POST") {
      if (!hit(`portal:up:${session.sub}`, 40, 3_600_000))
        return out({ error: "Too many uploads. Please try again later." }, 429);
      if (Number(request.headers.get("content-length") ?? "0") > MAX_UPLOAD)
        return out({ error: "That file is too large" }, 413);
      if (!w.candidateIds.length) return out({ error: "We could not find your profile" }, 404);
      const bytes = Buffer.from(await request.arrayBuffer());
      const name = decodeURIComponent(request.headers.get("x-file-name") ?? "document").slice(
        0,
        160,
      );
      let last: DocError | null = null;
      for (const cid of w.candidateIds) {
        try {
          return out(await uploadDocument(db, ws.id, cid, id, { name, bytes }));
        } catch (e) {
          if (e instanceof DocError && e.status === 404) last = e;
          else throw e;
        }
      }
      throw last ?? new DocError(404, "We could not find that document request");
    }
    if (resource === "messages" && m === "GET")
      return out(await messagesFor(w, url.searchParams.get("application_id") ?? ""));
    if (resource === "messages" && m === "POST") {
      const b = await body(request, 8000);
      return out(await sendMessage(w, String(b.application_id ?? ""), String(b.body ?? "")), 201);
    }
    if (resource === "offers" && !id && m === "GET") return out(await offersFor(w));
    if (resource === "offers" && id && !action && m === "GET") return out(await offerDetail(w, id));
    if (resource === "offers" && id && action === "respond" && m === "POST") {
      const b = await body(request, 4000);
      const a = String(b.action ?? "");
      if (a !== "accept" && a !== "decline" && a !== "counter")
        return out({ error: "Choose accept, decline or ask for a change" }, 400);
      return out(await respondToOffer(w, id, a, String(b.note ?? "")));
    }
    if (resource === "consents" && m === "GET") return out(await consentsFor(w));
    if (resource === "consents" && m === "POST") {
      const b = await body(request, 1000);
      return out(await setConsent(w, String(b.purpose ?? ""), b.given !== false));
    }
    if (resource === "my-data" && !id && m === "GET") return out(await myData(w));
    if (resource === "my-data" && id === "request" && m === "POST")
      return out(await requestMyData(w, (await body(request, 3000)) as never), 201);
    return out({ error: "Not found" }, 404);
  } catch (e) {
    if (e instanceof PortalError || e instanceof DocError)
      return out({ error: e.message }, e.status);
    throw e;
  }
}

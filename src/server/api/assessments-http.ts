/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * HTTP doors of assessments.
 *   Public, token scoped, no login: /api/t/:token/...  (the candidate test page at /t/:token). Rate limited per IP and per token.
 *   Signed-in staff: /api/assessments/file/:id and /api/assessments/snapshot/:id (uploaded answers and webcam snapshots; every read is audited).
 * Wrong, revoked and expired tokens look alike (404 / 410). Nothing here ever returns an answer key.
 */
import { getDb } from "../db/client";
import { actorFromAuth } from "../ats/actor";
import { AtsError } from "../ats/ctx";
import { hit } from "../careers/guards";
import { rateLimit } from "../rest/limits";
import {
  MAX_UPLOAD_BYTES,
  describeInvite,
  getState,
  nextSection,
  recordEvents,
  recordSnapshot,
  saveAnswer,
  saveUpload,
  startAttempt,
  startLimitFor,
  submitAttempt,
} from "../assessments/attempt";
import { runCode } from "../assessments/code";
import { fileForDownload, snapshotImage } from "../assessments/results";
import { clientIp, currentUser, json, sameOrigin } from "./http";

const HEADERS = {
  "cache-control": "no-store",
  "x-robots-tag": "noindex, nofollow",
  "referrer-policy": "no-referrer",
};
const out = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  json(body, { status, headers: { ...HEADERS, ...extra } });

const num = (n: string, d: number) => (Number(process.env[n]) > 0 ? Number(process.env[n]) : d);
export const testLimits = () => ({
  perIpPerMin: num("ASSESSMENT_PER_IP_PER_MIN", 1200),
  perTokenPerMin: num("ASSESSMENT_PER_TOKEN_PER_MIN", 180),
  startsPerIpPerHour: num("ASSESSMENT_STARTS_PER_IP_PER_HOUR", 300),
  uploadsPerTokenPerHour: num("ASSESSMENT_UPLOADS_PER_TOKEN_PER_HOUR", 40),
});

async function readJson(request: Request, maxBytes = 3_000_000): Promise<any> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > maxBytes) throw new AtsError(413, "too_large", "That request is too large");
  const text = await request.text();
  if (text.length > maxBytes) throw new AtsError(413, "too_large", "That request is too large");
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new AtsError(400, "invalid_request", "That request could not be read");
  }
}

/** /api/t/:token[/action[/id]] */
export async function handleTestApi(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const parts = url.pathname
    .replace(/^\/api\/t\//, "")
    .split("/")
    .filter(Boolean);
  const token = parts[0] ?? "";
  const action = parts[1] ?? "";
  const qid = parts[2];
  const ip = clientIp(request);
  const L = testLimits();
  const ipKey = ip ?? "unknown";
  if (
    !hit(`t:ip:${ipKey}`, L.perIpPerMin, 60_000) ||
    !hit(`t:tok:${token.slice(0, 16)}`, L.perTokenPerMin, 60_000)
  )
    return out({ error: "Too many requests. Please wait a moment.", code: "rate_limited" }, 429, {
      "retry-after": "30",
    });
  const method = request.method;
  if (method !== "GET") {
    if (!sameOrigin(request))
      return out({ error: "Request origin not allowed", code: "forbidden" }, 403);
  }
  const db = getDb();
  try {
    if (!action && method === "GET") return out(await describeInvite(db, token));
    if (action === "state" && method === "GET") return out(await getState(db, token));
    if (action === "start" && method === "POST") {
      const limit = await startLimitFor(db, token);
      if (
        !hit(
          `t:start:${limit.assessmentId}:${ipKey}`,
          limit.perHour ?? L.startsPerIpPerHour,
          3_600_000,
        )
      )
        return out({ error: "Too many starts from this network", code: "rate_limited" }, 429);
      const b = await readJson(request, 20_000);
      return out(
        await startAttempt(
          db,
          token,
          {
            consent: b.consent && typeof b.consent === "object" ? b.consent : undefined,
            device: typeof b.device === "string" ? b.device : undefined,
          },
          ip,
        ),
      );
    }
    if (action === "answers" && qid && method === "PUT") {
      const b = await readJson(request);
      return out(await saveAnswer(db, token, qid, b));
    }
    if (action === "files" && qid && method === "POST") {
      if (!hit(`t:up:${token.slice(0, 16)}`, L.uploadsPerTokenPerHour, 3_600_000))
        return out({ error: "Too many uploads", code: "rate_limited" }, 429);
      const declared = Number(request.headers.get("content-length") ?? "0");
      if (declared > MAX_UPLOAD_BYTES + 256 * 1024)
        return out({ error: "That file is too large", code: "too_large" }, 413);
      let form: FormData;
      try {
        form = await request.formData();
      } catch {
        return out({ error: "That upload could not be read", code: "invalid_request" }, 400);
      }
      const f = form.get("file");
      if (!(f instanceof File))
        return out({ error: "Choose a file", code: "invalid_request" }, 400);
      return out(
        await saveUpload(db, token, qid, {
          name: f.name,
          type: f.type,
          bytes: Buffer.from(await f.arrayBuffer()),
        }),
      );
    }
    if (action === "run" && qid && method === "POST") {
      const b = await readJson(request, 200_000);
      return out(
        await runCode(db, token, qid, {
          language: String(b.language ?? ""),
          source: String(b.source ?? ""),
          full: !!b.full,
        }),
      );
    }
    if (action === "next-section" && method === "POST") return out(await nextSection(db, token));
    if (action === "submit" && method === "POST") return out(await submitAttempt(db, token));
    if (action === "events" && method === "POST") {
      const b = await readJson(request, 200_000);
      return out(await recordEvents(db, token, Array.isArray(b.events) ? b.events : [], ip));
    }
    if (action === "snapshot" && method === "POST") {
      const b = await readJson(request, 150_000);
      return out(await recordSnapshot(db, token, b));
    }
    return out({ error: "Not found", code: "not_found" }, 404);
  } catch (e) {
    if (e instanceof AtsError) return out({ error: e.message, code: e.code }, e.status);
    throw e;
  }
}

async function staffActor(request: Request) {
  const user = await currentUser(request);
  if (!user) return null;
  const rl = rateLimit(`afile:${user.id}`, 120);
  if (!rl.ok) return "limited" as const;
  return actorFromAuth(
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
}

/** GET /api/assessments/file/:id : an uploaded answer, as a download. Never shown inline, never sniffed. */
export async function assessmentFile(request: Request, id: string): Promise<Response> {
  const a = await staffActor(request);
  if (!a) return json({ error: "Please sign in" }, { status: 401 });
  if (a === "limited")
    return json({ error: "Too many file requests: wait a minute" }, { status: 429 });
  try {
    const f = await fileForDownload(a, id);
    return new Response(new Uint8Array(f.content), {
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename="${f.filename.replace(/[^\w.\- ]/g, "_")}"`,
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

/** GET /api/assessments/snapshot/:id : a webcam snapshot (JPEG), decrypted for people who may grade. Audited. */
export async function assessmentSnapshot(request: Request, id: string): Promise<Response> {
  const a = await staffActor(request);
  if (!a) return json({ error: "Please sign in" }, { status: 401 });
  if (a === "limited") return json({ error: "Too many requests: wait a minute" }, { status: 429 });
  try {
    const dataUrl = await snapshotImage(a, id);
    const b64 = dataUrl.replace(/^data:image\/jpeg;base64,/, "");
    return new Response(Buffer.from(b64, "base64"), {
      headers: {
        "content-type": "image/jpeg",
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (e) {
    if (e instanceof AtsError) return json({ error: e.message }, { status: e.status });
    throw e;
  }
}

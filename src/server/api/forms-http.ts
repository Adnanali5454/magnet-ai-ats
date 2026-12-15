/** Public HTTP doors of Magnet Forms under /api/forms/public/<slug>/...: save, resume, submit, upload, slots. No login; see forms/public.ts for the guards. */
import { AtsError } from "../ats/ctx";
import { getDb } from "../db/client";
import {
  bookingSlots,
  loadPublicForm,
  resumeResponse,
  saveResponse,
  uploadFile,
  type PublicCtx,
} from "../forms/public";
import { submitResponse } from "../forms/submit";
import { formsLimits, readVariantCookie, stampSetCookie, variantSetCookie } from "../forms/common";
import { log } from "../log";
import { clientIp, json } from "./http";

const ctxOf = (request: Request): PublicCtx => ({
  ip: clientIp(request),
  ua: request.headers.get("user-agent") ?? "",
  cookie: request.headers.get("cookie"),
});

/** Reads a body but stops as soon as it is larger than `max` bytes, even when the sender hides the size. */
async function boundedBody(request: Request, max: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > max) return null;
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
async function readJson(request: Request): Promise<unknown> {
  const body = await boundedBody(request, formsLimits().maxBodyBytes);
  if (!body)
    throw new AtsError(413, "too_large", "That is too large to send. Shorten your answers.");
  try {
    return JSON.parse(new TextDecoder().decode(body) || "{}");
  } catch {
    throw new AtsError(400, "invalid_request", "That could not be read.");
  }
}

function fail(e: unknown): Response {
  if (e instanceof AtsError) {
    const d = (e.details ?? {}) as { field?: string; problems?: unknown };
    return json(
      { error: e.message, code: e.code, field: d.field, problems: d.problems },
      { status: e.status },
    );
  }
  log.error("forms public error", { error: e instanceof Error ? e.message : String(e) });
  return json({ error: "Something went wrong. Please try again." }, { status: 500 });
}

export async function formsPublic(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const m = /^\/api\/forms\/public\/([a-z0-9-]{3,61})(?:\/([a-z]+))?\/?$/.exec(url.pathname);
  if (!m) return json({ error: "Not found" }, { status: 404 });
  const [, slug, action = ""] = m;
  const db = getDb();
  const ctx = ctxOf(request);
  try {
    if (request.method === "GET" && action === "") {
      // the side of an A/B test is assigned here and kept by a signed cookie; a link or query cannot choose it
      const sticky = readVariantCookie(slug, ctx.cookie);
      const form = await loadPublicForm(db, slug, sticky);
      const headers: Record<string, string> = {};
      if (form.state === "open" && sticky !== form.variant)
        headers["set-cookie"] = variantSetCookie(slug, form.variant);
      const res = json(form, { headers });
      if (form.state === "open") res.headers.append("set-cookie", stampSetCookie(slug));
      return res;
    }
    if (request.method === "GET" && action === "resume")
      return json(await resumeResponse(db, slug, url.searchParams.get("token") ?? "", ctx));
    if (request.method === "GET" && action === "slots")
      return json(await bookingSlots(db, slug, url.searchParams.get("q") ?? "", ctx));
    if (request.method !== "POST") return json({ error: "Method not allowed" }, { status: 405 });
    if (action === "save") return json(await saveResponse(db, slug, await readJson(request), ctx));
    if (action === "submit")
      return json(await submitResponse(db, slug, await readJson(request), ctx), { status: 201 });
    if (action === "upload") {
      const L = formsLimits();
      const ct = request.headers.get("content-type") ?? "";
      if (!ct.toLowerCase().startsWith("multipart/form-data"))
        return json({ error: "Send the file as multipart/form-data." }, { status: 415 });
      const body = await boundedBody(request, L.maxMediaBytes + 256 * 1024);
      if (!body)
        return json(
          {
            error: `The file is too large. Use a file under ${Math.round(L.maxMediaBytes / 1048576)} MB.`,
          },
          { status: 413 },
        );
      const form = await new Request(request.url, {
        method: "POST",
        headers: { "content-type": ct },
        body: body as unknown as BodyInit,
      })
        .formData()
        .catch(() => null);
      const file = form?.get("file");
      if (!form || !(file instanceof File))
        return json({ error: "Attach a file." }, { status: 422 });
      const out = await uploadFile(
        db,
        slug,
        {
          token: String(form.get("token") ?? ""),
          questionId: String(form.get("question") ?? ""),
          filename: file.name,
          bytes: new Uint8Array(await file.arrayBuffer()),
        },
        ctx,
      );
      return json(out, { status: 201 });
    }
    return json({ error: "Not found" }, { status: 404 });
  } catch (e) {
    return fail(e);
  }
}

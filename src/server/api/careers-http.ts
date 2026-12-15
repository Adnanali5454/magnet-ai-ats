/** Public HTTP doors of the careers site: job list, resume preview, apply, tracked link redirect, feeds, sitemap, robots. No login. */
import { getDb } from "../db/client";
import { clientIp, json } from "./http";
import { handleApply, parseResumePreview, type ApplyInput } from "../careers/apply";
import { careersLimits } from "../careers/guards";
import { indeedXmlFeed, jobsJsonFeed, jobsXmlFeed, robotsTxt, sitemapXml } from "../careers/feeds";
import { listPublicJobs, lookupPublicJob } from "../careers/jobs";
import { recordClick } from "../careers/links";
import { publicWorkspaceId, siteConfig } from "../careers/site";
import { CONSENT_PURPOSES, jobSlug } from "@/lib/careers";

const SHORT = { "cache-control": "public, max-age=300, stale-while-revalidate=600" };

/** Reads a request body but stops (413) as soon as it is larger than `max` bytes, even when the sender hides the size. */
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

async function readForm(request: Request): Promise<FormData | Response> {
  const L = careersLimits();
  const ct = request.headers.get("content-type") ?? "";
  if (!ct.toLowerCase().startsWith("multipart/form-data"))
    return json({ error: "Send the form as multipart/form-data." }, { status: 415 });
  const body = await boundedBody(request, L.maxFileBytes + 256 * 1024);
  if (!body)
    return json(
      {
        error: `The upload is too large. Use a file under ${Math.round(L.maxFileBytes / 1048576)} MB.`,
        field: "resume",
      },
      { status: 413 },
    );
  try {
    return await new Request(request.url, {
      method: "POST",
      headers: { "content-type": ct },
      body: body as unknown as BodyInit,
    }).formData();
  } catch {
    return json({ error: "That form could not be read." }, { status: 400 });
  }
}

const str = (f: FormData, k: string) => (typeof f.get(k) === "string" ? (f.get(k) as string) : "");

export async function careersJobs(request: Request): Promise<Response> {
  const db = getDb();
  const ws = await publicWorkspaceId(db);
  if (!ws) return json({ jobs: [], total: 0, facets: {} }, { headers: SHORT });
  const u = new URL(request.url).searchParams;
  const exp = u.get("exp");
  const r = await listPublicJobs(db, ws, {
    q: u.get("q") ?? undefined,
    location: u.get("location") ?? undefined,
    type: u.get("type") ?? undefined,
    team: u.get("team") ?? undefined,
    workMode: u.get("mode") ?? undefined,
    exp: exp != null && exp !== "" ? Number(exp) : undefined,
  });
  return json(r, { headers: SHORT });
}

export async function careersParse(request: Request): Promise<Response> {
  const form = await readForm(request);
  if (form instanceof Response) return form;
  const file = form.get("resume");
  if (!(file instanceof File))
    return json({ error: "Attach a resume.", field: "resume" }, { status: 422 });
  const r = await parseResumePreview(
    getDb(),
    { filename: file.name, bytes: new Uint8Array(await file.arrayBuffer()) },
    clientIp(request),
  );
  return r.ok ? json({ fields: r.fields }) : json({ error: r.error }, { status: r.status });
}

export async function careersApply(request: Request): Promise<Response> {
  const form = await readForm(request);
  if (form instanceof Response) return form;
  const file = form.get("resume");
  let answers: ApplyInput["answers"] = [];
  try {
    const raw = JSON.parse(str(form, "answers") || "[]");
    if (Array.isArray(raw))
      answers = raw
        .slice(0, 30)
        .map((a) => ({ id: String(a?.id ?? "").slice(0, 40), answer: String(a?.answer ?? "") }));
  } catch {
    /* bad JSON means no answers; required ones are reported below */
  }
  const input: ApplyInput = {
    slug: str(form, "job").slice(0, 200),
    fullName: str(form, "fullName"),
    email: str(form, "email"),
    phone: str(form, "phone"),
    city: str(form, "city"),
    linkedin: str(form, "linkedin"),
    coverNote: str(form, "coverNote"),
    links: str(form, "links").split(/\s+/).filter(Boolean),
    answers,
    consents: {
      processing: str(form, "consent_processing") === "on",
      talent_pool: str(form, "consent_talent_pool") === "on",
      whatsapp: str(form, "consent_whatsapp") === "on",
    },
    attribution: {
      src: str(form, "src"),
      cmp: str(form, "cmp"),
      tl: str(form, "tl"),
      ref: str(form, "ref"),
    },
    resume:
      file instanceof File
        ? { filename: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }
        : null,
    website: str(form, "website"),
    captchaToken: str(form, "captcha"),
    ip: clientIp(request),
    idempotencyKey: str(form, "key").slice(0, 100) || undefined,
  };
  const r = await handleApply(getDb(), input);
  return r.ok
    ? json({ ok: true, reference: r.reference }, { status: 201 })
    : json(
        { error: r.error, field: r.field },
        { status: r.status, headers: r.status === 429 ? { "retry-after": "600" } : {} },
      );
}

/** GET /j/<job-slug>?src&cmp : count the click, then send the visitor to the job page with the tracking values. */
export async function jobRedirect(request: Request, slug: string): Promise<Response> {
  const db = getDb();
  const ws = await publicWorkspaceId(db);
  if (!ws) return new Response("Not found", { status: 404 });
  const found = await lookupPublicJob(db, ws, slug);
  if (found.state === "gone")
    return new Response("This job is closed.", {
      status: 410,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  if (found.state !== "open") return new Response("Not found", { status: 404 });
  const u = new URL(request.url).searchParams;
  const isBot = /bot|crawl|spider|preview|facebookexternalhit|slurp/i.test(
    request.headers.get("user-agent") ?? "",
  );
  const r = isBot
    ? { location: `/careers/jobs/${jobSlug(found.job)}` }
    : await recordClick(db, ws, found.job, u.get("src"), u.get("cmp"));
  return new Response(null, {
    status: 302,
    headers: {
      location: r.location,
      "cache-control": "no-store",
      "referrer-policy": "strict-origin-when-cross-origin",
    },
  });
}

export async function consentInfo(): Promise<Response> {
  return json({ purposes: CONSENT_PURPOSES }, { headers: SHORT });
}

const xml = (body: string, type = "application/xml") =>
  new Response(body, {
    headers: {
      "content-type": `${type}; charset=utf-8`,
      "cache-control": "public, max-age=300",
      "x-content-type-options": "nosniff",
    },
  });

export async function feedJson() {
  return json(await jobsJsonFeed(getDb()), { headers: SHORT });
}
export async function feedXml() {
  return xml(await jobsXmlFeed(getDb()));
}
export async function feedIndeed() {
  return xml(await indeedXmlFeed(getDb()));
}
export async function sitemap() {
  return xml(await sitemapXml(getDb()));
}
export async function robots() {
  const site = await siteConfig(getDb());
  return new Response(robotsTxt(site), {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=3600",
    },
  });
}

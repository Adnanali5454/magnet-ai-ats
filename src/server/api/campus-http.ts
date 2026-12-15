/**
 * Public doors of campus hiring. No login: a published drive page is public by design (it shows only what the job already makes public) and the
 * TPO portal is opened by an unguessable link token in the path, which fixes the college. Rate limited per address; bodies are small; answers
 * never carry e-mail, phone, marks (before results are published) or anything of another college.
 */
import { getDb } from "../db/client";
import { AtsError } from "../ats/ctx";
import { hit } from "../careers/guards";
import { log } from "../log";
import { publicDriveInfo, registerLimits, registerPublic } from "../campus/register";
import {
  requestTpoLink,
  resolveTpo,
  tpoApprove,
  tpoOverview,
  tpoStudents,
  tpoUpload,
} from "../campus/tpo";
import { clientIp, json } from "./http";

const WINDOW = 10 * 60_000;
const tooMany = () =>
  json(
    { error: "Too many tries. Please wait a few minutes." },
    { status: 429, headers: { "retry-after": "120" } },
  );
function fail(e: unknown): Response {
  if (e instanceof AtsError)
    return json(
      { error: e.message, code: e.code, ...(e.details ? { details: e.details } : {}) },
      { status: e.status },
    );
  log.error("campus public", { error: String(e) });
  return json({ error: "Something went wrong. Please try again." }, { status: 500 });
}
const readBody = async (request: Request, max: number): Promise<unknown> => {
  const text = await request.text();
  if (text.length > max) throw new AtsError(413, "too_large", "That request is too large.");
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new AtsError(400, "invalid", "That request could not be read.");
  }
};

export async function campusPublic(request: Request, rest: string): Promise<Response> {
  const parts = rest.split("/").filter(Boolean);
  const ip = clientIp(request) ?? "unknown";
  const db = getDb();
  try {
    // /drive/{slug}  and  /drive/{slug}/register
    if (parts[0] === "drive" && parts[1]) {
      if (!hit(`campus:read:${ip}`, registerLimits().read, WINDOW)) return tooMany();
      if (parts.length === 2 && request.method === "GET")
        return json(await publicDriveInfo(db, parts[1]));
      if (parts[2] === "register" && request.method === "POST")
        return json(await registerPublic(db, parts[1], await readBody(request, 4000), ip), {
          status: 201,
        });
    }
    // /tpo/request-link
    if (parts[0] === "tpo" && parts[1] === "request-link" && request.method === "POST") {
      const b = ((await readBody(request, 1000)) ?? {}) as { email?: string };
      return json(await requestTpoLink(db, String(b.email ?? ""), ip));
    }
    // /tpo/{token}[/drives/{id}/(students|approve)]
    if (parts[0] === "tpo" && parts[1]) {
      if (!hit(`campus:tpo:${ip}`, 240, WINDOW)) return tooMany();
      const s = await resolveTpo(db, parts[1]);
      if (parts.length === 2 && request.method === "GET") return json(await tpoOverview(s));
      if (parts[2] === "drives" && parts[3]) {
        if (parts[4] === "students" && request.method === "GET")
          return json(await tpoStudents(s, parts[3]));
        if (parts[4] === "students" && request.method === "POST")
          return json(await tpoUpload(s, parts[3], await readBody(request, 600_000)));
        if (parts[4] === "approve" && request.method === "POST")
          return json(await tpoApprove(s, parts[3], (await readBody(request, 100_000)) as never));
      }
    }
    return json({ error: "Not found" }, { status: 404 });
  } catch (e) {
    return fail(e);
  }
}

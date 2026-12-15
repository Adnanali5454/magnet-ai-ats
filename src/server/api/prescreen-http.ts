/**
 * Public doors of the voice pre-screen. The candidate's page is opened by the link token in the path. The agent worker posts the finished transcript
 * with a bearer secret (the LiveKit Agents connector). Both are rate limited; bodies are capped.
 */
import { getDb } from "../db/client";
import { AtsError } from "../ats/ctx";
import { hit } from "../careers/guards";
import { log } from "../log";
import { ingestAgentTranscript, publicVoiceConsent, publicVoiceInfo } from "../prescreen/voice";
import { clientIp, json } from "./http";

const WINDOW = 10 * 60_000;
function fail(e: unknown): Response {
  if (e instanceof AtsError) return json({ error: e.message, code: e.code }, { status: e.status });
  log.error("prescreen public", { error: String(e) });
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

export async function prescreenPublic(request: Request, rest: string): Promise<Response> {
  const parts = rest.split("/").filter(Boolean);
  const ip = clientIp(request) ?? "unknown";
  try {
    if (parts[0] === "voice" && parts[1]) {
      if (
        !hit(`prescreen:voice:${ip}`, 60, WINDOW) ||
        !hit(`prescreen:voice:t:${parts[1].slice(0, 12)}`, 30, WINDOW)
      )
        return json(
          { error: "Too many tries. Please wait a few minutes." },
          { status: 429, headers: { "retry-after": "120" } },
        );
      if (parts.length === 2 && request.method === "GET")
        return json(await publicVoiceInfo(getDb(), parts[1]));
      if (parts[2] === "consent" && request.method === "POST")
        return json(await publicVoiceConsent(getDb(), parts[1], await readBody(request, 1000)));
    }
    if (parts[0] === "agent" && parts[1] === "transcript" && request.method === "POST") {
      if (!hit(`prescreen:agent:${ip}`, 120, WINDOW))
        return json({ error: "Too many requests" }, { status: 429 });
      const bearer = /^Bearer (.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? null;
      return json(await ingestAgentTranscript(getDb(), bearer, await readBody(request, 2_000_000)));
    }
    return json({ error: "Not found" }, { status: 404 });
  } catch (e) {
    return fail(e);
  }
}

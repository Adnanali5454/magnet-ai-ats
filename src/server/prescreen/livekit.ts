/**
 * LiveKit side of the voice pre-screen. Two small things only:
 *   - an access token for the candidate's browser (a JWT signed with the API secret, claims as LiveKit documents them: iss = API key, sub = identity,
 *     video grants, an optional room configuration that dispatches the named agent);
 *   - a server token and the RoomService calls to make and close a room (Twirp over HTTPS).
 * The default `fixtureProvider` makes no network call: rooms are named locally and the join token is real but points at the configured address. The
 * `liveProvider` talks to a LiveKit server through the connector's logging fetch. Neither has been run against a real LiveKit project from here:
 * the connector says so, and the whole voice pre-screen sits behind its own switch.
 */
import { createHmac } from "node:crypto";

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export interface TokenGrant {
  room: string;
  roomJoin?: boolean;
  roomCreate?: boolean;
  roomList?: boolean;
  roomAdmin?: boolean;
  canPublish?: boolean;
  canSubscribe?: boolean;
}
export function livekitJwt(
  apiKey: string,
  apiSecret: string,
  o: {
    identity: string;
    name?: string;
    ttlSec: number;
    grant: Partial<TokenGrant>;
    metadata?: string;
    agentName?: string;
    nowMs?: number;
  },
): string {
  const now = Math.floor((o.nowMs ?? Date.now()) / 1000);
  const claims: Record<string, unknown> = {
    iss: apiKey,
    sub: o.identity,
    nbf: now - 5,
    exp: now + o.ttlSec,
    video: o.grant,
    ...(o.name ? { name: o.name } : {}),
    ...(o.metadata ? { metadata: o.metadata } : {}),
    ...(o.agentName ? { roomConfig: { agents: [{ agentName: o.agentName }] } } : {}),
  };
  const head = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64(JSON.stringify(claims));
  const sig = createHmac("sha256", apiSecret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}

export interface LiveKitSettings {
  url: string;
  apiKey: string;
  apiSecret: string;
  agentName: string;
}
export interface RoomPlan {
  room: string;
  /** first name, job title and the questions: the only things the agent is told */
  metadata: {
    session_id: string;
    first_name: string;
    job_title: string;
    questions: { id: string; text: string }[];
    language?: string;
  };
}
export interface VoiceProvider {
  id: "fixture" | "livekit";
  createRoom(plan: RoomPlan): Promise<{ room: string }>;
  candidateToken(plan: RoomPlan, identity: string): { url: string; token: string };
  closeRoom(room: string): Promise<void>;
}

const httpUrl = (u: string) =>
  u.replace(/^wss:/, "https:").replace(/^ws:/, "http:").replace(/\/$/, "");

export function fixtureProvider(s: LiveKitSettings): VoiceProvider {
  return {
    id: "fixture",
    async createRoom(plan) {
      return { room: plan.room };
    },
    candidateToken(plan, identity) {
      return {
        url: s.url,
        token: livekitJwt(s.apiKey, s.apiSecret, {
          identity,
          ttlSec: 3600,
          grant: { room: plan.room, roomJoin: true, canPublish: true, canSubscribe: true },
          metadata: JSON.stringify({ session_id: plan.metadata.session_id }),
          agentName: s.agentName,
        }),
      };
    },
    async closeRoom() {},
  };
}

type Fetch = (
  url: string,
  init?: RequestInit,
  opts?: { action: string; mask?: string[] },
) => Promise<Response>;
export function liveProvider(s: LiveKitSettings, doFetch: Fetch): VoiceProvider {
  const server = (grant: Partial<TokenGrant>) =>
    livekitJwt(s.apiKey, s.apiSecret, { identity: "magnet-server", ttlSec: 300, grant });
  const call = async (method: string, body: unknown, grant: Partial<TokenGrant>) => {
    const res = await doFetch(
      `${httpUrl(s.url)}/twirp/livekit.RoomService/${method}`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${server(grant)}` },
        body: JSON.stringify(body),
      },
      { action: `livekit_${method}`, mask: [s.apiSecret] },
    );
    if (res.status >= 400) throw new Error(`LiveKit answered HTTP ${res.status}`);
    return res;
  };
  return {
    id: "livekit",
    async createRoom(plan) {
      await call(
        "CreateRoom",
        {
          name: plan.room,
          empty_timeout: 300,
          max_participants: 3,
          metadata: JSON.stringify(plan.metadata),
        },
        { room: plan.room, roomCreate: true },
      );
      return { room: plan.room };
    },
    candidateToken: fixtureProvider(s).candidateToken,
    async closeRoom(room) {
      await call("DeleteRoom", { room }, { room, roomCreate: true });
    },
  };
}

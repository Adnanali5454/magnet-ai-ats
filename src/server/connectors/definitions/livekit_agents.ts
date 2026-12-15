/**
 * LiveKit Agents: the voice pre-screen's rooms and the worker that asks the questions (ml/livekit-agent). Complete and switchable here. Until
 * "make real calls" is ticked it runs in fixture mode: no request leaves Magnet, rooms are named locally and join tokens are real but unused.
 * The LiveKit calls follow LiveKit's public documentation and have NOT been run against a LiveKit project from here.
 */
import { z } from "zod";
import { registerConnector } from "../registry";
import { cfg, judge } from "./helpers";
import { livekitJwt } from "../../prescreen/livekit";
import { AGENT_SECRET_KEY, hashAgentSecret, newAgentSecret } from "../../prescreen/agent-secret";

registerConnector({
  id: "livekit_agents",
  name: "LiveKit Agents",
  group: "AI",
  icon: "mic",
  availability: "live",
  availabilityNote:
    "The voice pre-screen is behind its own switch (Settings > Pre-screen). Request shapes follow LiveKit's documentation and have not been run against a real LiveKit project. Fixture mode needs no LiveKit account.",
  endpointsVerified: false,
  description:
    "Voice rooms and an AI interviewer for the pre-screen call. The agent worker (ml/livekit-agent) posts the transcript back; Magnet keeps it in the same pipeline as phone interviews.",
  docsUrl: "https://docs.livekit.io/agents/",
  auth: "api_key",
  modes: ["native"],
  defaultMode: "native",
  configSchema: z.object({
    url: z.string().trim().url().max(300).optional(),
    agentName: z.string().trim().max(60).optional(),
    liveCalls: z.boolean().optional(),
  }),
  configLabels: {
    url: { label: "LiveKit address", help: "Starts with wss:// (from your LiveKit project)." },
    agentName: {
      label: "Agent name",
      help: "The name the worker registers with. Default magnet-prescreen.",
    },
    liveCalls: {
      label: "Make real calls to LiveKit",
      help: "Off = fixture mode: nothing leaves Magnet.",
    },
  },
  credentials: [
    { key: "api_key", label: "API key", secret: true, required: true },
    { key: "api_secret", label: "API secret", secret: true, required: true },
  ],
  actions: [
    {
      name: "rotate_agent_secret",
      label: "New agent secret",
      description:
        "Makes the secret the agent worker sends with the finished transcript. Shown once, only its hash is kept, and it replaces the old one at once.",
      write: true,
      input: z.object({}),
      async run(ctx, _i, { dryRun }) {
        if (dryRun)
          return { dry_run: true, would: "make a new agent secret and replace the old one" };
        const secret = newAgentSecret();
        await ctx.saveCredentials({ [AGENT_SECRET_KEY]: hashAgentSecret(secret) });
        return {
          dry_run: false,
          agent_secret: secret,
          note: "Shown once. Put it in the worker's MAGNET_AGENT_SECRET.",
        };
      },
    },
    {
      name: "agent_secret_status",
      label: "Agent secret status",
      description: "Says whether an agent secret is set. Never shows it.",
      write: false,
      input: z.object({}),
      async run(ctx) {
        return { set: !!ctx.credentials[AGENT_SECRET_KEY] };
      },
    },
  ],
  async test(ctx) {
    const url = cfg<string>(ctx, "url");
    if (!url) return { ok: false, message: "Not set up: LiveKit address" };
    if (ctx.config.liveCalls !== true)
      return {
        ok: true,
        message:
          "Fixture mode: no call was made. Tick 'Make real calls to LiveKit' when you are ready to test the project.",
      };
    const token = livekitJwt(ctx.credentials.api_key, ctx.credentials.api_secret, {
      identity: "magnet-test",
      ttlSec: 60,
      grant: { room: "", roomList: true },
    });
    const res = await ctx.fetch(
      `${url.replace(/^wss:/, "https:").replace(/^ws:/, "http:").replace(/\/$/, "")}/twirp/livekit.RoomService/ListRooms`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: "{}",
      },
      { action: "test", mask: [ctx.credentials.api_secret, token] },
    );
    return judge(res, "Connected to LiveKit.");
  },
});

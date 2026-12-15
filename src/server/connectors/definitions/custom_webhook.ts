import { z } from "zod";
import { registerConnector } from "../registry";
import { signStandardWebhook, newSecret } from "../../webhooks/signing";
import { assertSafeUrl, safeRequest } from "../../webhooks/ssrf";
import { cfg } from "./helpers";

/** Generic outbound webhook: POST JSON to any https URL (SSRF guarded, Standard Webhooks signed). Inbound lives under /hooks/in/<token>. */
async function post(url: string, secret: string | undefined, body: unknown) {
  assertSafeUrl(url);
  const raw = JSON.stringify(body);
  const id = `msg_${Date.now().toString(36)}`;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "user-agent": "Magnet-Webhooks/1",
  };
  if (secret)
    Object.assign(headers, signStandardWebhook(secret, id, Math.floor(Date.now() / 1000), raw));
  return safeRequest(url, { method: "POST", headers, body: raw, timeoutMs: 10_000 });
}

registerConnector({
  id: "custom_webhook",
  name: "Custom webhook",
  group: "Developer",
  icon: "webhook",
  availability: "live",
  endpointsVerified: true,
  description:
    "Send JSON to any address you choose, signed so the receiver can check it came from Magnet. Incoming webhooks are in Developer settings.",
  auth: "webhook_url",
  configSchema: z.object({ url: z.string().trim().url().max(500).optional() }),
  configLabels: {
    url: {
      label: "Send to",
      help: "Must be https and a public address.",
      placeholder: "https://example.com/hooks/magnet",
    },
  },
  credentials: [
    {
      key: "signing_secret",
      label: "Signing secret",
      secret: true,
      help: "Optional. Leave empty to generate none; receivers verify with it.",
    },
  ],
  noCredentialsNeeded: true,
  channels: {
    custom: async (ctx, msg) => {
      const url = cfg<string>(ctx, "url");
      if (!url) throw new Error("Set the address first");
      const r = await post(url, ctx.credentials.signing_secret, { type: "message", ...msg });
      if (r.status >= 400) throw new Error(`Receiver answered HTTP ${r.status}`);
      return { providerMessageId: undefined };
    },
  },
  actions: [
    {
      name: "send",
      label: "Send JSON",
      write: true,
      description: "POST a JSON payload to the configured address.",
      input: z.object({ payload: z.record(z.string(), z.unknown()) }),
      async run(ctx, input: { payload: Record<string, unknown> }, { dryRun }) {
        const url = cfg<string>(ctx, "url");
        if (!url) throw new Error("Set the address first");
        if (dryRun)
          return { dryRun: true, wouldSendTo: url.replace(/\?.*$/, ""), payload: input.payload };
        const r = await post(url, ctx.credentials.signing_secret, input.payload);
        return { status: r.status };
      },
    },
  ],
  async test(ctx) {
    const url = cfg<string>(ctx, "url");
    if (!url) return { ok: false, message: "Not set up: add the address to send to." };
    try {
      const r = await post(url, ctx.credentials.signing_secret, {
        type: "magnet.test",
        time: new Date().toISOString(),
      });
      if (r.status >= 200 && r.status < 300)
        return {
          ok: true,
          message: `Receiver answered HTTP ${r.status}.`,
          account: new URL(url).host,
        };
      return { ok: false, message: `Receiver answered HTTP ${r.status}.` };
    } catch (e) {
      return {
        ok: false,
        message: e instanceof Error ? e.message : "Could not reach the receiver",
      };
    }
  },
});
export { newSecret };

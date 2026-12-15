/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Messaging providers for the communication hub: Gupshup (default WhatsApp), MSG91 (SMS and WhatsApp), Spur and Sigmo. Each one sends through
 * `channels`, reads its own delivery and reply webhooks through `inboundWebhook`, and has a connection test. The request and webhook shapes
 * live in src/server/comms/providers; none of these has been run against a real account yet, so `endpointsVerified` is false.
 */
import { z } from "zod";
import { registerConnector } from "../registry";
import type { ConnectorContext, ConnectorDefinition, OutboundMessage, SendResult } from "../types";
import { cfg, judge } from "./helpers";
import { ProviderError, type ParsedWebhook, type SendParams } from "../../comms/providers/types";
import {
  buildGupshupSend,
  GUPSHUP_BASE,
  parseGupshupWebhook,
  readGupshupSend,
} from "../../comms/providers/gupshup";
import { buildMsg91Send, parseMsg91Webhook, readMsg91Send } from "../../comms/providers/msg91";
import {
  buildGenericSend,
  parseGenericWebhook,
  readGenericSend,
} from "../../comms/providers/generic";
import {
  URL_TOKEN_HEADER,
  hashUrlToken,
  newUrlToken,
  signatureOk,
  urlTokenOk,
  webhookUrl,
} from "../../comms/webhook-auth";

const secret = (key: string, label: string, help?: string) => ({
  key,
  label,
  secret: true,
  required: true,
  help,
});
const webhookSecret = {
  key: "webhook_secret",
  label: "Webhook signing secret",
  secret: true,
  required: false,
  help: "Required once the provider is switched on: callbacks must carry an HMAC-SHA256 of the body in the x-signature header. With an x-timestamp header the signature covers timestamp.body and the timestamp must be within five minutes.",
};

type Do = (
  url: string,
  init: RequestInit,
  mask: string[],
) => Promise<{ status: number; text: string }>;
const doFetch =
  (ctx: ConnectorContext): Do =>
  async (url, init, mask) => {
    const res = await ctx.fetch(url, init, { action: "send_message", mask });
    return { status: res.status, text: await res.text() };
  };
const paramsOf = (m: OutboundMessage): SendParams => (m.params ?? {}) as unknown as SendParams;
const wrap = async (f: () => Promise<{ providerMessageId: string }>): Promise<SendResult> => {
  try {
    return await f();
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    // a timeout or a network failure: worth another try
    throw new ProviderError(e instanceof Error ? e.message : String(e), false, "network");
  }
};

const TOKEN_KEY = "webhook_url_token_hash";

/**
 * Once the connector is switched on its callbacks must be authenticated: a signature when a signing secret is set, otherwise (only for providers that
 * cannot sign, `urlToken`) the secret in the callback address, or nothing is accepted. A signing secret always wins: it is never bypassed by the token.
 */
function inbound(
  parse: (payload: any) => ParsedWebhook,
  opts: { urlToken?: boolean } = {},
): ConnectorDefinition["inboundWebhook"] {
  return {
    verify: (raw, headers, ctx) => {
      const secret = ctx.credentials.webhook_secret;
      if (!secret && opts.urlToken && ctx.credentials[TOKEN_KEY])
        return urlTokenOk(headers.get(URL_TOKEN_HEADER), ctx.credentials[TOKEN_KEY]);
      return signatureOk(raw, headers, secret, { required: !!ctx.enabled });
    },
    handle: async (e) => parse(e.payload),
  };
}

/** The two actions that give a provider without signatures its address secret: shown once, only the hash is kept, rotating replaces it. */
const urlTokenActions = (provider: string): ConnectorDefinition["actions"] => [
  {
    name: "rotate_webhook_token",
    label: "New callback secret",
    description:
      "Makes a new secret for the callback address (add ?wt=<secret> to it in the provider's dashboard). It is shown once and replaces the old one immediately. Use it for a provider that cannot sign callbacks; a signing secret, when set, still wins.",
    write: true,
    input: z.object({}),
    async run(ctx, _i, { dryRun }) {
      if (dryRun)
        return { dry_run: true, would: "make a new callback secret and replace the old one" };
      const token = newUrlToken();
      await ctx.saveCredentials({ [TOKEN_KEY]: hashUrlToken(token) });
      return {
        dry_run: false,
        callback_url: `${webhookUrl(ctx.workspaceId, provider)}?wt=${token}`,
        note: "Shown once. Paste it into the provider now; the old address stops working.",
      };
    },
  },
  {
    name: "webhook_token_status",
    label: "Callback secret status",
    description: "Says whether a callback secret is set. Never shows it.",
    write: false,
    input: z.object({}),
    async run(ctx) {
      return {
        set: !!ctx.credentials[TOKEN_KEY],
        signing_secret_set: !!ctx.credentials.webhook_secret,
      };
    },
  },
];

registerConnector({
  id: "gupshup",
  name: "Gupshup",
  group: "Messaging",
  icon: "message-circle",
  availability: "live",
  availabilityNote:
    "WhatsApp sending, delivery tracking and replies are built. Request shapes follow Gupshup's public documentation and have not been run against a real account yet: test in the sandbox before switching on.",
  endpointsVerified: false,
  description:
    "WhatsApp templates and sessions, delivery status and inbound messages. Default WhatsApp provider for candidates.",
  docsUrl: "https://docs.gupshup.io",
  auth: "api_key",
  modes: ["via_hris", "native"],
  defaultMode: "via_hris",
  configSchema: z.object({
    appName: z.string().trim().max(100).optional(),
    senderNumber: z.string().trim().max(20).optional(),
  }),
  configLabels: {
    appName: { label: "App name" },
    senderNumber: {
      label: "Sender number",
      help: "Digits with the country code, for example 919800000000.",
    },
  },
  credentials: [
    secret("api_key", "API key"),
    webhookSecret,
    {
      key: "inbound_token",
      label: "Inbound token",
      secret: true,
      help: "Any long random text. Add it to the callback address in Gupshup as ?token=... so only Gupshup can post CVs to Magnet.",
    },
  ],
  actions: [
    ...urlTokenActions("gupshup")!,
    {
      name: "read_inbound_sample",
      label: "Check an inbound message",
      description:
        "Reads a Gupshup inbound message body the way the CV capture would and says what Magnet would do. Changes nothing.",
      write: false,
      input: z.object({ body: z.record(z.string(), z.unknown()) }),
      async run(_ctx, input: { body: Record<string, unknown> }) {
        const { parseGupshup } = await import("../../capture/whatsapp");
        const m = parseGupshup(input.body);
        return m
          ? { recognised: true, type: m.type, has_file: m.type === "file" }
          : {
              recognised: false,
              note: "Not a message (delivery receipts and other events are ignored).",
            };
      },
    },
  ],
  channels: {
    whatsapp: (ctx, m) =>
      wrap(async () => {
        const p = paramsOf(m);
        const req = buildGupshupSend(
          ctx.config as any,
          ctx.credentials.api_key,
          m.to[0],
          m.body ?? "",
          p,
        );
        const r = await doFetch(ctx)(req.url, req.init, [ctx.credentials.api_key]);
        return readGupshupSend(r.status, r.text);
      }),
  },
  inboundWebhook: inbound(parseGupshupWebhook, { urlToken: true }),
  async test(ctx) {
    const app = cfg<string>(ctx, "appName");
    if (!app) return { ok: false, message: "Not set up: app name" };
    const res = await ctx.fetch(
      `${GUPSHUP_BASE}/wa/api/v1/template/list/${encodeURIComponent(app)}`,
      { headers: { apikey: ctx.credentials.api_key } },
      { action: "test", mask: [ctx.credentials.api_key] },
    );
    return judge(res, "Connected to Gupshup.");
  },
});

registerConnector({
  id: "msg91",
  name: "MSG91",
  group: "Messaging",
  icon: "smartphone",
  availability: "live",
  availabilityNote:
    "SMS (DLT templates) and WhatsApp sending, delivery reports and replies are built. Shapes follow MSG91's public documentation and have not been run against a real account yet.",
  endpointsVerified: false,
  description: "SMS with DLT templates, WhatsApp and OTP for the candidate portal.",
  docsUrl: "https://docs.msg91.com",
  auth: "api_key",
  modes: ["via_hris", "native"],
  defaultMode: "via_hris",
  configSchema: z.object({
    senderId: z.string().trim().max(20).optional(),
    whatsappNumber: z.string().trim().max(20).optional(),
    whatsappNamespace: z.string().trim().max(100).optional(),
  }),
  configLabels: {
    senderId: { label: "SMS sender id", help: "The DLT registered header." },
    whatsappNumber: { label: "WhatsApp integrated number" },
    whatsappNamespace: { label: "WhatsApp template namespace" },
  },
  credentials: [secret("authkey", "Auth key"), webhookSecret],
  actions: urlTokenActions("msg91"),
  channels: {
    sms: (ctx, m) =>
      wrap(async () => {
        const req = buildMsg91Send(
          ctx.config as any,
          ctx.credentials.authkey,
          "sms",
          m.to[0],
          m.body ?? "",
          paramsOf(m),
        );
        const r = await doFetch(ctx)(req.url, req.init, [ctx.credentials.authkey]);
        return readMsg91Send(r.status, r.text);
      }),
    whatsapp: (ctx, m) =>
      wrap(async () => {
        const req = buildMsg91Send(
          ctx.config as any,
          ctx.credentials.authkey,
          "whatsapp",
          m.to[0],
          m.body ?? "",
          paramsOf(m),
        );
        const r = await doFetch(ctx)(req.url, req.init, [ctx.credentials.authkey]);
        return readMsg91Send(r.status, r.text);
      }),
  },
  inboundWebhook: inbound(parseMsg91Webhook, { urlToken: true }),
  async test(ctx) {
    const res = await ctx.fetch(
      "https://control.msg91.com/api/v5/user/getBalance",
      { headers: { authkey: ctx.credentials.authkey } },
      { action: "test", mask: [ctx.credentials.authkey] },
    );
    return judge(res, "Connected to MSG91.");
  },
});

function generic(
  id: string,
  name: string,
  extra: Partial<ConnectorDefinition>,
  channels: ("sms" | "whatsapp")[],
) {
  registerConnector({
    group: "Messaging",
    endpointsVerified: false,
    auth: "api_key",
    configSchema: z.object({
      baseUrl: z.string().trim().url().max(300).optional(),
      sendPath: z.string().trim().max(120).optional(),
    }),
    configLabels: {
      baseUrl: { label: "API address", help: "From your account." },
      sendPath: { label: "Send path", help: "Starts with a slash. Default /messages." },
    },
    credentials: [secret("api_key", "API key"), webhookSecret],
    channels: Object.fromEntries(
      channels.map((ch) => [
        ch,
        (ctx: ConnectorContext, m: OutboundMessage) =>
          wrap(async () => {
            const req = buildGenericSend(
              cfg<string>(ctx, "baseUrl"),
              cfg<string>(ctx, "sendPath"),
              ctx.credentials.api_key,
              ch,
              m.to[0],
              m.body ?? "",
              paramsOf(m),
            );
            const r = await doFetch(ctx)(req.url, req.init, [ctx.credentials.api_key]);
            return readGenericSend(r.status, r.text);
          }),
      ]),
    ) as ConnectorDefinition["channels"],
    inboundWebhook: inbound(parseGenericWebhook),
    async test(ctx) {
      const base = cfg<string>(ctx, "baseUrl");
      if (!base) return { ok: false, message: "Not set up: API address" };
      const res = await ctx.fetch(
        base,
        { headers: { authorization: `Bearer ${ctx.credentials.api_key}` } },
        { action: "test", mask: [ctx.credentials.api_key] },
      );
      return judge(res, `Connected to ${name}.`);
    },
    id,
    name,
    ...extra,
  } as ConnectorDefinition);
}

generic(
  "spur",
  "Spur",
  {
    icon: "zap",
    availability: "planned",
    availabilityNote:
      "Sending and replies are built on a plain JSON envelope (docs/COMMS.md) because Spur's API address and shapes are not verified. Keep it off until a sandbox test passes.",
    description: "WhatsApp and Instagram automations, keyword triggers, webhooks in and out.",
    modes: ["via_hris", "native"],
    defaultMode: "via_hris",
  },
  ["whatsapp"],
);
generic(
  "sigmo",
  "Sigmo",
  {
    icon: "messages-square",
    availability: "waiting",
    availabilityNote:
      "Waiting for API docs and a key from Sigmo. The adapter speaks the same plain JSON envelope as Spur (docs/COMMS.md) until the real shapes are known.",
    description: "Business texting: SMS, RCS, WhatsApp, email, two-way chats and reminders.",
    docsUrl: "https://sigmo.ai",
  },
  ["sms", "whatsapp"],
);

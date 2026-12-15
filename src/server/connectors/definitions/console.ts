import { z } from "zod";
import { registerConnector } from "../registry";
import { log } from "../../log";

/** Development messaging provider: writes the message to the structured log instead of sending anything. */
registerConnector({
  id: "console_messaging",
  name: "Console (development)",
  group: "Messaging",
  icon: "terminal",
  availability: "live",
  endpointsVerified: true,
  description:
    "Writes messages to the server log instead of sending them. For development and demos.",
  auth: "internal",
  noCredentialsNeeded: true,
  configSchema: z.object({}),
  credentials: [],
  channels: {
    email: async (_c, m) => {
      log.info("console message", { channel: "email", to: m.to, subject: m.subject });
      return { note: "logged" };
    },
    sms: async (_c, m) => {
      log.info("console message", { channel: "sms", to: m.to });
      return { note: "logged" };
    },
    whatsapp: async (_c, m) => {
      log.info("console message", { channel: "whatsapp", to: m.to });
      return { note: "logged" };
    },
  },
  actions: [
    {
      name: "send_test",
      label: "Send a test message",
      write: true,
      description: "Log a test message.",
      input: z.object({
        to: z.string().default("test@example.test"),
        body: z.string().default("Hello from Magnet"),
      }),
      async run(_c, i: { to: string; body: string }, { dryRun }) {
        if (!dryRun) log.info("console test message", { to: i.to, body: i.body });
        return { dryRun, logged: !dryRun };
      },
    },
  ],
  async test() {
    return {
      ok: true,
      message: "Messages will be written to the server log.",
      account: "server log",
    };
  },
});

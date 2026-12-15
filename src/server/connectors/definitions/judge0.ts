/**
 * Judge0 code runner (plan 7.15, 5.x: Judge0 is AGPL, so it runs as its own container and we only talk to it over HTTP).
 * Coding questions run candidate code there. With no URL set the tests say plainly that the runner is off and a person reads the code.
 * Switch on: add the base URL (and the auth token if your Judge0 has one), then switch the connector on.
 * `GET /about` is part of the Judge0 CE API and needs no auth unless the install is locked down.
 */
import { z } from "zod";
import { keyed } from "./keyed";
import { cfg } from "./helpers";

keyed({
  id: "judge0",
  name: "Judge0",
  group: "Developer",
  icon: "terminal",
  availability: "live",
  verified: true,
  description:
    "Runs candidate code against hidden test cases in a separate sandbox. Without it coding answers are saved and read by a person.",
  docsUrl: "https://ce.judge0.com",
  noCredentialsNeeded: true,
  config: { baseUrl: z.string().trim().url().max(300).optional() },
  configLabels: {
    baseUrl: {
      label: "Judge0 address",
      help: "The address of your own Judge0 server, for example https://judge0.example.com",
      placeholder: "https://judge0.example.com",
    },
  },
  credentials: [
    {
      key: "auth_token",
      label: "Auth token",
      secret: true,
      required: false,
      help: "Only if your Judge0 asks for the X-Auth-Token header.",
    },
  ],
  request: (ctx) => {
    const base = cfg(ctx, "baseUrl");
    if (!base) return { ok: false as const, message: "Not set up: add the Judge0 address" };
    const t = ctx.credentials.auth_token;
    return {
      url: `${String(base).replace(/\/+$/, "")}/about`,
      init: t ? { headers: { "x-auth-token": t } } : undefined,
      mask: t ? [t] : [],
    };
  },
  okMessage: "Judge0 answered.",
  account: (b) => (b && typeof b.version === "string" ? `Judge0 ${b.version}` : undefined),
});

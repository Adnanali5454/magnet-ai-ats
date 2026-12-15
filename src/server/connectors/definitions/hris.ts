import { z } from "zod";
import { registerConnector } from "../registry";
import { cfg, judge } from "./helpers";

/**
 * HRIS bridge. Env fallbacks: HRIS_URL, HRIS_BRIDGE_KEY, HRIS_BRIDGE_SECRET. Auth is the HRIS's API key pair
 * (`Authorization: token key:secret`, docs/API.md in HRIS). The auth work package owns the full bridge client; this connector is
 * the minimal fetch used by the Control Center test and health check.
 */
export const hrisBase = (cfgUrl?: string) =>
  (cfgUrl || process.env.HRIS_URL || "").replace(/\/$/, "");

registerConnector({
  id: "hris",
  name: "HRIS bridge",
  group: "HRIS and LMS",
  icon: "link-2",
  availability: "live",
  description:
    "Roles, org data, policies, offers, e-sign and onboarding from HRIS. Also sends messages through the HRIS's own channels.",
  endpointsVerified: true,
  auth: "api_key",
  configSchema: z.object({ baseUrl: z.string().trim().url().max(300).optional() }),
  configLabels: {
    baseUrl: {
      label: "HRIS address",
      help: "Leave empty to use HRIS_URL.",
      placeholder: "https://hr.example.com",
    },
  },
  credentials: [
    {
      key: "bridge_key",
      label: "Bridge key",
      secret: false,
      required: false,
      help: "Empty: HRIS_BRIDGE_KEY is used.",
    },
    {
      key: "bridge_secret",
      label: "Bridge secret",
      secret: true,
      required: false,
      help: "Empty: HRIS_BRIDGE_SECRET is used.",
    },
  ],
  noCredentialsNeeded: true,
  async test(ctx) {
    const base = hrisBase(cfg(ctx, "baseUrl"));
    const key = ctx.credentials.bridge_key || process.env.HRIS_BRIDGE_KEY;
    const secret = ctx.credentials.bridge_secret || process.env.HRIS_BRIDGE_SECRET;
    if (!base || !key || !secret)
      return { ok: false, message: "Not set up: HRIS address, key and secret are needed." };
    const res = await ctx.fetch(
      `${base}/api/magnet/v1/org`,
      { headers: { authorization: `token ${key}:${secret}` } },
      { action: "test", mask: [key, secret] },
    );
    return judge(res, "Connected to HRIS.", () => base.replace(/^https?:\/\//, ""));
  },
});

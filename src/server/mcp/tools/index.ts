import { z } from "zod";
import { can } from "@/lib/roles";
import {
  connectorDetail,
  listConnectors,
  runTest,
  setEnabled,
  ConnectorError,
} from "../../connectors/instance";
import { connectorActionCatalogue, runConnectorAction } from "../../connectors/actions";
import { listApiKeys } from "../../rest/keys";
import { createSubscription, listSubscriptions } from "../../webhooks/outbound";
import { EVENT_CATALOGUE } from "../../webhooks/events";
import { registerMcpTool, SCOPE_READ, SCOPE_WRITE, type ToolContext } from "../registry";

const dryRun = z
  .boolean()
  .default(true)
  .describe("true (default) only shows what would happen; set false to do it");

function need(ctx: ToolContext, cap: Parameters<typeof can>[1]) {
  if (!ctx.auth.user || !can(ctx.auth.user.roles, cap))
    throw new Error("The person behind this key is not allowed to do that");
}
const actor = (ctx: ToolContext) => ({
  userId: ctx.auth.user?.id ?? null,
  label: `mcp:${ctx.auth.keyName}`,
});

registerMcpTool({
  name: "magnet_whoami",
  group: "account",
  scope: SCOPE_READ,
  readOnly: true,
  title: "Who am I",
  description: "Shows which person, roles, workspace and API key this connection uses. Start here.",
  async run(_a, ctx) {
    return {
      user: ctx.auth.user,
      workspace_id: ctx.auth.workspaceId,
      key: { id: ctx.auth.keyId, name: ctx.auth.keyName, scopes: ctx.auth.scopes },
    };
  },
});

registerMcpTool({
  name: "api_keys_info",
  group: "account",
  scope: SCOPE_READ,
  readOnly: true,
  title: "API key info",
  description:
    "Lists API keys (name, prefix, scopes, last used, revoked). Never returns key values. Magnet Admin only.",
  async run(_a, ctx) {
    need(ctx, "developer.manage");
    return { keys: await listApiKeys(ctx.db, ctx.auth.workspaceId) };
  },
});

registerMcpTool({
  name: "connectors_list",
  group: "connectors",
  scope: SCOPE_READ,
  readOnly: true,
  title: "List connectors",
  description:
    "Every connector with its status (ok, warning, error, off, not_set_up), mode and last check. Never returns credentials.",
  async run(_a, ctx) {
    need(ctx, "integrations.view");
    return { connectors: await listConnectors(ctx.db, ctx.auth.workspaceId) };
  },
});

registerMcpTool({
  name: "connectors_get",
  group: "connectors",
  scope: SCOPE_READ,
  readOnly: true,
  title: "Get a connector",
  description:
    "One connector: settings, which credentials are set (not their values), scopes, usage and recent masked logs.",
  input: z.object({ connector: z.string() }),
  async run(a: { connector: string }, ctx) {
    need(ctx, "integrations.view");
    return connectorDetail(ctx.db, ctx.auth.workspaceId, a.connector);
  },
});

registerMcpTool({
  name: "connectors_test",
  group: "connectors",
  scope: SCOPE_READ,
  title: "Test a connector",
  description:
    "Runs the connector's connection test (one harmless call to the provider) and records the result. Magnet Admin only.",
  input: z.object({ connector: z.string() }),
  async run(a: { connector: string }, ctx) {
    need(ctx, "integrations.manage");
    return runTest(ctx.db, ctx.auth.workspaceId, a.connector, ctx.auth.user?.id);
  },
});

registerMcpTool({
  name: "connectors_set_enabled",
  group: "connectors",
  scope: SCOPE_WRITE,
  title: "Switch a connector on or off",
  description:
    "Switches a connector on or off. dry_run defaults to true. Switching on runs the connection test. Magnet Admin only.",
  input: z.object({ connector: z.string(), enabled: z.boolean(), dry_run: dryRun }),
  async run(a: { connector: string; enabled: boolean; dry_run: boolean }, ctx) {
    need(ctx, "integrations.manage");
    if (a.dry_run)
      return { dry_run: true, would: `${a.enabled ? "switch on" : "switch off"} ${a.connector}` };
    await setEnabled(ctx.db, ctx.auth.workspaceId, a.connector, a.enabled, actor(ctx));
    return { dry_run: false, done: true };
  },
});

registerMcpTool({
  name: "webhooks_list_subscriptions",
  group: "webhooks",
  scope: SCOPE_READ,
  readOnly: true,
  title: "List webhook subscriptions",
  description: `Outbound webhook subscriptions. Event catalogue: ${EVENT_CATALOGUE.join(", ")}.`,
  async run(_a, ctx) {
    need(ctx, "developer.manage");
    return { subscriptions: await listSubscriptions(ctx.db, ctx.auth.workspaceId) };
  },
});

registerMcpTool({
  name: "webhooks_create_subscription",
  group: "webhooks",
  scope: SCOPE_WRITE,
  title: "Create a webhook subscription",
  description:
    "Subscribes an https URL to events. dry_run defaults to true. The signing secret is returned once. Magnet Admin only.",
  input: z.object({
    url: z.string().url(),
    events: z.array(z.string()).min(1),
    description: z.string().optional(),
    dry_run: dryRun,
  }),
  async run(a: { url: string; events: string[]; description?: string; dry_run: boolean }, ctx) {
    need(ctx, "developer.manage");
    if (a.dry_run) return { dry_run: true, would: `deliver ${a.events.join(", ")} to ${a.url}` };
    const r = await createSubscription(ctx.db, ctx.auth.workspaceId, actor(ctx), a);
    return { dry_run: false, subscription: r.subscription, secret: r.secret };
  },
});

/**
 * Generic registration helper (plan 8.1): every connector action becomes a tool `connector_<id>_<action>`. Write actions take dry_run
 * (default true) and need the write scope. Call once at start-up; safe to call again.
 */
export function registerConnectorActionTools() {
  for (const a of connectorActionCatalogue()) {
    const name = `connector_${a.connector}_${a.name}`.slice(0, 64);
    registerMcpTool({
      name,
      group: "connectors",
      scope: a.write ? SCOPE_WRITE : SCOPE_READ,
      readOnly: !a.write,
      title: `${a.connectorName}: ${a.label}`,
      description: `${a.description}${a.write ? " Write action: dry_run defaults to true." : ""}`,
      input: z.object({ input: z.record(z.string(), z.unknown()).default({}), dry_run: dryRun }),
      async run(args: { input: Record<string, unknown>; dry_run: boolean }, ctx) {
        need(ctx, "integrations.manage");
        try {
          return await runConnectorAction(
            ctx.db,
            ctx.auth.workspaceId,
            a.connector,
            a.name,
            args.input,
            {
              dryRun: a.write ? args.dry_run : false,
              userId: ctx.auth.user?.id,
              label: `mcp:${ctx.auth.keyName}`,
            },
          );
        } catch (e) {
          if (e instanceof ConnectorError) throw new Error(e.message);
          throw e;
        }
      },
    });
  }
}
registerConnectorActionTools();
import "./ats";
import "./intake";
import "./careers";
import "./screening";
import "./search";
import "./assessments";
import "./interviews";
import "./transcripts";
import "./offers";
import "./verification";
import "./referrals";
import "./forms";
import "./capture";
import "./comms";
import "./campus";

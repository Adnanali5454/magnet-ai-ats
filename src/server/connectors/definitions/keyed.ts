/* eslint-disable @typescript-eslint/no-explicit-any */
/** Small factory for connectors whose test is one authenticated GET. Keeps each provider to a few lines. */
import { z } from "zod";
import { registerConnector } from "../registry";
import type {
  Availability,
  ConnectorContext,
  ConnectorDefinition,
  ConnectorGroup,
  PermissionRow,
  TestResult,
} from "../types";
import { judge, plannedAction } from "./helpers";

export interface KeyedSpec {
  id: string;
  name: string;
  group: ConnectorGroup;
  icon: string;
  description: string;
  availability: Availability;
  availabilityNote?: string;
  verified: boolean;
  docsUrl?: string;
  config?: Record<string, z.ZodType>;
  configLabels?: ConnectorDefinition["configLabels"];
  credentials: ConnectorDefinition["credentials"];
  modes?: ConnectorDefinition["modes"];
  defaultMode?: ConnectorDefinition["defaultMode"];
  permissions?: PermissionRow[];
  requiredScopes?: string[];
  oauth?: ConnectorDefinition["oauth"];
  channels?: ConnectorDefinition["channels"];
  /** build the request, or return a TestResult directly when the connector cannot call anything */
  request?(
    ctx: ConnectorContext,
  ): { url: string; init?: RequestInit; mask?: string[] } | TestResult;
  okMessage?: string;
  account?(body: any): string | undefined;
  /** extra check on a 2xx JSON body (Slack and Telegram answer 200 with ok:false) */
  accept?(body: any): string | null;
  planned?: [name: string, label: string, phase: string][];
  /** real actions, listed before the planned stubs */
  actions?: ConnectorDefinition["actions"];
  /** periodic health check; defaults to test() */
  health?: ConnectorDefinition["health"];
  dependsOn?: string[];
  noCredentialsNeeded?: boolean;
  auth?: ConnectorDefinition["auth"];
}

export function keyed(s: KeyedSpec) {
  registerConnector({
    id: s.id,
    name: s.name,
    group: s.group,
    icon: s.icon,
    description: s.description,
    availability: s.availability,
    availabilityNote: s.availabilityNote,
    endpointsVerified: s.verified,
    docsUrl: s.docsUrl,
    auth: s.auth ?? (s.oauth ? "oauth2" : "api_key"),
    configSchema: z.object(s.config ?? {}) as z.ZodObject<z.ZodRawShape>,
    configLabels: s.configLabels,
    credentials: s.credentials,
    modes: s.modes,
    defaultMode: s.defaultMode,
    permissions: s.permissions,
    requiredScopes: s.requiredScopes,
    oauth: s.oauth,
    channels: s.channels,
    dependsOn: s.dependsOn,
    noCredentialsNeeded: s.noCredentialsNeeded,
    actions: [
      ...(s.actions ?? []),
      ...(s.planned ?? []).map(([n, l, p]) => plannedAction(n, l, p)),
    ],
    health: s.health,
    async test(ctx) {
      const r = s.request!(ctx);
      if ("ok" in r) return r;
      const res = await ctx.fetch(r.url, r.init, { action: "test", mask: r.mask });
      const base = await judge(res, s.okMessage ?? `Connected to ${s.name}.`, s.account);
      if (base.ok && s.accept) {
        const body = await res
          .clone()
          .json()
          .catch(() => null);
        const why = s.accept(body);
        if (why) return { ok: false, message: why };
      }
      return base;
    },
  });
}

/**
 * Connector framework contract (plan 8.1). A connector TYPE is code: one file in `definitions/` calling `registerConnector`.
 * A connector INSTANCE is a row in `connectors` (config, status, mode) plus encrypted rows in `connector_credentials`.
 * Pattern adapted from HRIS.
 */
import type { z } from "zod";
import type { Db } from "../db/client";

export const CONNECTOR_GROUPS = [
  "Identity",
  "Email and Calendar",
  "Messaging",
  "Social and Ads",
  "Job boards",
  "Automation platforms",
  "Data",
  "AI",
  "HRIS and LMS",
  "Developer",
] as const;
export type ConnectorGroup = (typeof CONNECTOR_GROUPS)[number];

/** Channels a connector can deliver messages on. */
export type Channel = "email" | "whatsapp" | "sms" | "teams" | "slack" | "telegram" | "custom";

/** native: Magnet holds the credential. via_hris: Magnet asks the HRIS bridge to send (plan 8.1). */
export type ConnectorMode = "native" | "via_hris";

/**
 * live: works today.  planned: definition complete, the real logic arrives in a later phase (the test call works, actions are stubs).
 * waiting: blocked on something outside our hands (API docs, an approval).
 */
export type Availability = "live" | "planned" | "waiting";

/** Status chips in the Control Center. */
export type ConnectorStatus = "ok" | "warning" | "error" | "off" | "not_set_up";

export interface CredentialField {
  key: string;
  label: string;
  help?: string;
  /** shown masked in forms and never returned by the API */
  secret?: boolean;
  required?: boolean;
  placeholder?: string;
}

export interface TestResult {
  ok: boolean;
  message: string;
  /** the connected identity (mailbox, page, number) */
  account?: string;
  /** scopes the provider says were granted, when it tells us */
  scopes?: string[];
}

export interface OutboundMessage {
  channel: Channel;
  to: string[];
  subject?: string;
  body?: string;
  template?: string;
  params?: Record<string, unknown>;
}
export interface SendResult {
  providerMessageId?: string;
  note?: string;
}

export interface FetchOptions {
  /** short action name stored in the log, for example "test" or "send_message" */
  action: string;
  timeoutMs?: number;
  /** secret values to mask in the log in addition to the known credentials */
  mask?: string[];
  /**
   * Log status, size and timing only, never the request or response body. Set it for every call that carries candidate or
   * mail data (Meta field_data, mail bodies, sheet rows). Connector types in NO_BODY_TYPES default to true.
   */
  noBody?: boolean;
}

/** What a connector function receives: decrypted credentials, config, a logging fetch, and helpers. Never leaves the server. */
export interface ConnectorContext {
  db: Db;
  workspaceId: string;
  type: string;
  mode: ConnectorMode;
  connectorId: string | null;
  /** the connector is switched on in this workspace */
  enabled?: boolean;
  config: Record<string, unknown>;
  credentials: Record<string, string>;
  scopesGranted: string[];
  userId?: string | null;
  /** fetch with a timeout. Writes an integration log (secrets masked) and bumps the usage counter. Looks up global fetch at call time. */
  fetch(url: string, init?: RequestInit, opts?: FetchOptions): Promise<Response>;
  /** merge new credentials (for example a refreshed access token) into the encrypted store */
  saveCredentials(patch: Record<string, string>, opts?: { expiresAt?: Date | null }): Promise<void>;
  /** the context of another connector (for example Excel Online borrowing the Microsoft 365 credentials) */
  other(type: string): Promise<ConnectorContext>;
}

export interface ConnectorAction<I = unknown, O = unknown> {
  name: string;
  label: string;
  description: string;
  input: z.ZodType<I>;
  /** write actions get an MCP `dry_run` flag (default true) and are blocked for read-only API keys */
  write: boolean;
  run(ctx: ConnectorContext, input: I, opts: { dryRun: boolean }): Promise<O>;
}

export interface OAuthSupport {
  /** scopes requested */
  scopes: string[];
  authorizeUrl(
    ctx: ConnectorContext,
    p: { state: string; redirectUri: string; codeChallenge: string },
  ): string;
  exchange(
    ctx: ConnectorContext,
    p: { code: string; redirectUri: string; codeVerifier: string },
  ): Promise<{ account?: string; scopes?: string[] }>;
  /** refresh the access token when it is about to expire */
  refresh?(ctx: ConnectorContext): Promise<void>;
}

export interface SyncResult {
  added: number;
  updated: number;
  skipped: number;
  message?: string;
}

export interface InboundEvent {
  ctx: ConnectorContext;
  rawBody: string;
  headers: Headers;
  payload: unknown;
}

/** A row in the "permissions" table on a connector page (LinkedIn uses it: sharing, page posts, comments, lead forms). */
export interface PermissionRow {
  scope: string;
  label: string;
  /** needs an approval from the provider before it can be granted */
  needsApproval?: boolean;
}

export interface ConnectorDefinition {
  /** stable id, lower_snake_case */
  id: string;
  name: string;
  group: ConnectorGroup;
  description: string;
  /** lucide icon name, kebab-case */
  icon: string;
  availability: Availability;
  /** plain sentence shown when availability is not live, for example "Waiting for API docs from Sigmo" */
  availabilityNote?: string;
  /** true when the provider endpoints used by test() were checked against the provider's public docs */
  endpointsVerified: boolean;
  docsUrl?: string;
  auth: "api_key" | "oauth2" | "webhook_url" | "service_account" | "internal" | "none";
  /** non secret settings, rendered as a form */
  configSchema: z.ZodObject<z.ZodRawShape>;
  /** short labels, defaults and help for config fields (keyed by config key) */
  configLabels?: Record<string, { label: string; help?: string; placeholder?: string }>;
  credentials: CredentialField[];
  /** modes this connector can run in; default ["native"] */
  modes?: ConnectorMode[];
  defaultMode?: ConnectorMode;
  /** other connector types whose credentials this one reuses (shown as a note, resolved with ctx.other) */
  dependsOn?: string[];
  permissions?: PermissionRow[];
  /** scopes the connector needs; missing ones are listed on the page */
  requiredScopes?: string[];
  oauth?: OAuthSupport;
  channels?: Partial<
    Record<Channel, (ctx: ConnectorContext, msg: OutboundMessage) => Promise<SendResult>>
  >;
  actions?: ConnectorAction[];
  sync?: { everyMinutes: number; run(ctx: ConnectorContext): Promise<SyncResult> };
  inboundWebhook?: {
    verify(rawBody: string, headers: Headers, ctx: ConnectorContext): Promise<boolean> | boolean;
    handle(event: InboundEvent): Promise<unknown>;
  };
  /** "Test connection". Uses ctx.fetch so it is logged and can be stubbed. */
  test(ctx: ConnectorContext): Promise<TestResult>;
  /** cheap periodic check run by the health monitor; defaults to test() */
  health?(ctx: ConnectorContext): Promise<TestResult>;
  /** revoke tokens where possible; the framework clears credentials afterwards */
  disconnect?(ctx: ConnectorContext): Promise<void>;
  /** the connector is usable without credentials (Console provider, Own distribution engine) */
  noCredentialsNeeded?: boolean;
}

/** A listed connector as the API and the UI see it. Nothing secret in here. */
export interface ConnectorView {
  id: string;
  name: string;
  group: ConnectorGroup;
  description: string;
  icon: string;
  availability: Availability;
  availabilityNote: string | null;
  endpointsVerified: boolean;
  docsUrl: string | null;
  auth: ConnectorDefinition["auth"];
  status: ConnectorStatus;
  enabled: boolean;
  mode: ConnectorMode;
  modes: ConnectorMode[];
  account: string | null;
  lastCheckedAt: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  hasActions: boolean;
  hasChannels: string[];
}

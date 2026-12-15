/**
 * Instance manager: loads a connector's config and decrypted credentials into a ConnectorContext, saves config and credentials
 * (encrypted, bound to the row with AAD), switches on and off, tests, disconnects. Every change is audit-logged.
 */
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { connectorCredentials, connectorUsage, connectors, integrationLogs } from "../db/schema";
import { decryptText, encryptText } from "../security/crypto";
import { writeAudit } from "../services/audit";
import { bodyForLog, viewBody, wantsNoBody } from "./log-bodies";
import { maskBody, maskHeaders, maskUrl } from "./mask";
import { getDefinition, allDefinitions } from "./registry";
import type {
  ConnectorContext,
  ConnectorDefinition,
  ConnectorMode,
  ConnectorStatus,
  ConnectorView,
  FetchOptions,
  TestResult,
} from "./types";
import { bumpUsage, periodOf } from "./usage";
import "./definitions";

export class ConnectorError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

const aad = (connectorId: string, key: string) => `connector:${connectorId}:${key}`;

export function requireDefinition(type: string): ConnectorDefinition {
  const d = getDefinition(type);
  if (!d) throw new ConnectorError(`Unknown connector: ${type}`, 404);
  return d;
}

async function row(db: Db, workspaceId: string, type: string) {
  const [r] = await db
    .select()
    .from(connectors)
    .where(and(eq(connectors.workspaceId, workspaceId), eq(connectors.type, type)));
  return r ?? null;
}

async function ensureRow(db: Db, workspaceId: string, def: ConnectorDefinition) {
  const existing = await row(db, workspaceId, def.id);
  if (existing) return existing;
  await db
    .insert(connectors)
    .values({
      workspaceId,
      type: def.id,
      name: def.name,
      enabled: false,
      status: "off",
      mode: def.defaultMode ?? def.modes?.[0] ?? "native",
    })
    .onConflictDoNothing();
  return (await row(db, workspaceId, def.id))!;
}

export async function readCredentials(
  db: Db,
  connectorId: string,
): Promise<Record<string, string>> {
  const rows = await db
    .select()
    .from(connectorCredentials)
    .where(eq(connectorCredentials.connectorId, connectorId));
  const out: Record<string, string> = {};
  for (const r of rows) out[r.key] = decryptText(r.valueEncrypted, aad(connectorId, r.key));
  return out;
}

export async function buildContext(
  db: Db,
  workspaceId: string,
  type: string,
  userId?: string | null,
  seen: string[] = [],
): Promise<ConnectorContext> {
  const def = requireDefinition(type);
  const r = await row(db, workspaceId, type);
  const credentials = r ? await readCredentials(db, r.id) : {};
  const known = Object.values(credentials);
  const ctx: ConnectorContext = {
    db,
    workspaceId,
    type,
    userId,
    mode: (r?.mode as ConnectorMode) ?? def.defaultMode ?? "native",
    connectorId: r?.id ?? null,
    enabled: r?.enabled ?? false,
    config: (r?.config as Record<string, unknown>) ?? {},
    credentials,
    scopesGranted: (r?.scopesGranted as string[]) ?? [],
    async fetch(url: string, init: RequestInit = {}, opts: FetchOptions = { action: "request" }) {
      const started = Date.now();
      const timeoutMs = Number(process.env.CONNECTOR_TIMEOUT_MS) || (opts.timeoutMs ?? 10_000);
      const mask = [...known, ...(opts.mask ?? [])];
      const noBody = wantsNoBody(type, opts);
      const ac = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let status: number | null = null;
      let respText: string | null = null;
      let error: string | null = null;
      try {
        const timeout = new Promise<never>((_, rej) => {
          timer = setTimeout(() => {
            ac.abort();
            rej(new Error(`Timed out after ${Math.round(timeoutMs / 1000)} s`));
          }, timeoutMs);
        });
        const res = await Promise.race([
          globalThis.fetch(url, { ...init, signal: ac.signal }),
          timeout,
        ]);
        status = res.status;
        try {
          respText = await res.clone().text();
        } catch {
          respText = null;
        }
        return res;
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
        throw e;
      } finally {
        clearTimeout(timer);
        const ok = error === null && status !== null && status < 400;
        const bodyText = typeof init.body === "string" ? init.body : null;
        try {
          await db.insert(integrationLogs).values({
            workspaceId,
            connectorId: r?.id ?? null,
            connectorType: type,
            direction: "outbound",
            action: opts.action,
            method: init.method ?? "GET",
            url: maskUrl(url, mask),
            requestHeaders: maskHeaders(init.headers as Record<string, string> | undefined, mask),
            requestBody: bodyForLog(bodyText, mask, noBody),
            responseStatus: status,
            responseBody: bodyForLog(respText, mask, noBody),
            durationMs: Date.now() - started,
            ok,
            error: error ? maskBody(error, mask) : null,
            createdBy: userId ?? null,
          });
          await bumpUsage(db, workspaceId, type, "calls");
          if (!ok) await bumpUsage(db, workspaceId, type, "errors");
        } catch {
          /* logging must never break the call */
        }
      }
    },
    async saveCredentials(patch, opts) {
      const rr = await ensureRow(db, workspaceId, def);
      ctx.connectorId = rr.id;
      await writeCredentials(db, rr.id, patch, opts?.expiresAt);
      Object.assign(ctx.credentials, patch);
    },
    async other(t: string) {
      if (seen.includes(t) || seen.length > 3)
        throw new ConnectorError("Connector dependency loop");
      return buildContext(db, workspaceId, t, userId, [...seen, type]);
    },
  };
  return ctx;
}

async function writeCredentials(
  db: Db,
  connectorId: string,
  patch: Record<string, string>,
  expiresAt?: Date | null,
) {
  for (const [key, value] of Object.entries(patch)) {
    if (value === "" || value == null) continue;
    const enc = encryptText(value, aad(connectorId, key));
    await db
      .insert(connectorCredentials)
      .values({ connectorId, key, valueEncrypted: enc, expiresAt: expiresAt ?? null })
      .onConflictDoUpdate({
        target: [connectorCredentials.connectorId, connectorCredentials.key],
        set: { valueEncrypted: enc, expiresAt: expiresAt ?? null },
      });
  }
}

export interface Actor {
  userId: string | null;
  label: string;
  ip?: string | null;
}

export async function saveSettings(
  db: Db,
  workspaceId: string,
  type: string,
  actor: Actor,
  input: {
    config?: Record<string, unknown>;
    credentials?: Record<string, string>;
    mode?: ConnectorMode;
  },
) {
  const def = requireDefinition(type);
  const r = await ensureRow(db, workspaceId, def);
  const set: Partial<typeof connectors.$inferInsert> = {};
  if (input.config) {
    const parsed = def.configSchema.partial().safeParse(input.config);
    if (!parsed.success)
      throw new ConnectorError(
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      );
    set.config = { ...(r.config as object), ...parsed.data };
  }
  if (input.mode) {
    if (!(def.modes ?? ["native"]).includes(input.mode))
      throw new ConnectorError(`${def.name} cannot run in ${input.mode} mode`);
    set.mode = input.mode;
  }
  if (input.credentials) {
    const allowed = new Set(def.credentials.map((c) => c.key));
    const bad = Object.keys(input.credentials).filter((k) => !allowed.has(k));
    if (bad.length) throw new ConnectorError(`Unknown credential field: ${bad.join(", ")}`);
    await writeCredentials(db, r.id, input.credentials);
  }
  if (r.status === "off" && !r.enabled) set.status = "off";
  if (Object.keys(set).length) await db.update(connectors).set(set).where(eq(connectors.id, r.id));
  await writeAudit(db, {
    workspaceId,
    actorUserId: actor.userId,
    actorLabel: actor.label,
    action: "connector.settings_changed",
    entityType: "connector",
    entityId: r.id,
    ip: actor.ip,
    after: {
      type,
      config: input.config,
      mode: input.mode,
      credentialFieldsChanged: Object.keys(input.credentials ?? {}),
    },
  });
}

export async function missingRequired(
  def: ConnectorDefinition,
  creds: Record<string, string>,
): Promise<string[]> {
  return def.credentials.filter((c) => c.required && !creds[c.key]).map((c) => c.label);
}

export async function setEnabled(
  db: Db,
  workspaceId: string,
  type: string,
  enabled: boolean,
  actor: Actor,
) {
  const def = requireDefinition(type);
  const r = await ensureRow(db, workspaceId, def);
  if (enabled && def.availability === "waiting")
    throw new ConnectorError(def.availabilityNote ?? "This connector is not available yet");
  if (enabled && !def.noCredentialsNeeded) {
    const missing = await missingRequired(def, await readCredentials(db, r.id));
    if (missing.length) throw new ConnectorError(`Fill in first: ${missing.join(", ")}`);
  }
  await db
    .update(connectors)
    .set({ enabled, status: enabled ? "warning" : "off" })
    .where(eq(connectors.id, r.id));
  await writeAudit(db, {
    workspaceId,
    actorUserId: actor.userId,
    actorLabel: actor.label,
    action: enabled ? "connector.enabled" : "connector.disabled",
    entityType: "connector",
    entityId: r.id,
    ip: actor.ip,
    after: { type },
  });
  if (enabled) await runTest(db, workspaceId, type, actor.userId);
}

export async function runTest(
  db: Db,
  workspaceId: string,
  type: string,
  userId?: string | null,
  mode: "test" | "health" = "test",
): Promise<TestResult> {
  const def = requireDefinition(type);
  const r = await ensureRow(db, workspaceId, def);
  const ctx = await buildContext(db, workspaceId, type, userId);
  let result: TestResult;
  const missing = def.noCredentialsNeeded ? [] : await missingRequired(def, ctx.credentials);
  if (missing.length) result = { ok: false, message: `Not set up: ${missing.join(", ")} missing` };
  else {
    try {
      result = await (mode === "health" && def.health ? def.health(ctx) : def.test(ctx));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      result = { ok: false, message: msg.slice(0, 300) };
    }
  }
  const fresh = await row(db, workspaceId, type);
  const status: ConnectorStatus = !fresh?.enabled ? "off" : result.ok ? "ok" : "error";
  await db
    .update(connectors)
    .set({
      lastCheckedAt: new Date(),
      status,
      lastError: result.ok ? null : maskBody(result.message, Object.values(ctx.credentials), 400),
      ...(result.account ? { account: result.account } : {}),
      ...(result.scopes ? { scopesGranted: result.scopes } : {}),
    })
    .where(eq(connectors.id, r.id));
  return result;
}

export async function disconnect(db: Db, workspaceId: string, type: string, actor: Actor) {
  const def = requireDefinition(type);
  const r = await ensureRow(db, workspaceId, def);
  if (def.disconnect) {
    try {
      await def.disconnect(await buildContext(db, workspaceId, type, actor.userId));
    } catch {
      /* best effort */
    }
  }
  await db.delete(connectorCredentials).where(eq(connectorCredentials.connectorId, r.id));
  await db
    .update(connectors)
    .set({ enabled: false, status: "off", account: null, scopesGranted: [], lastError: null })
    .where(eq(connectors.id, r.id));
  await writeAudit(db, {
    workspaceId,
    actorUserId: actor.userId,
    actorLabel: actor.label,
    action: "connector.disconnected",
    entityType: "connector",
    entityId: r.id,
    ip: actor.ip,
    after: { type },
  });
}

export function effectiveStatus(
  def: ConnectorDefinition,
  r: typeof connectors.$inferSelect | null,
  hasCreds: boolean,
): ConnectorStatus {
  if (!r) return "not_set_up";
  if (!r.enabled)
    return hasCreds || def.noCredentialsNeeded || Object.keys(r.config as object).length
      ? "off"
      : "not_set_up";
  return (r.status as ConnectorStatus) === "off" ? "warning" : (r.status as ConnectorStatus);
}

export async function listConnectors(db: Db, workspaceId: string): Promise<ConnectorView[]> {
  const rows = await db.select().from(connectors).where(eq(connectors.workspaceId, workspaceId));
  const creds = await db
    .select({ id: connectorCredentials.connectorId })
    .from(connectorCredentials);
  const withCreds = new Set(creds.map((c) => c.id));
  return allDefinitions().map((def) => {
    const r = rows.find((x) => x.type === def.id) ?? null;
    return {
      id: def.id,
      name: def.name,
      group: def.group,
      description: def.description,
      icon: def.icon,
      availability: def.availability,
      availabilityNote: def.availabilityNote ?? null,
      endpointsVerified: def.endpointsVerified,
      docsUrl: def.docsUrl ?? null,
      auth: def.auth,
      status: effectiveStatus(def, r, !!r && withCreds.has(r.id)),
      enabled: r?.enabled ?? false,
      mode: (r?.mode as ConnectorMode) ?? def.defaultMode ?? "native",
      modes: def.modes ?? ["native"],
      account: r?.account ?? null,
      lastCheckedAt: r?.lastCheckedAt?.toISOString() ?? null,
      lastSyncAt: r?.lastSyncAt?.toISOString() ?? null,
      lastError: r?.lastError ?? null,
      hasActions: !!def.actions?.length,
      hasChannels: Object.keys(def.channels ?? {}),
    };
  });
}

/** Detail for one connector page. Credentials are reported as set / not set only. */
export async function connectorDetail(db: Db, workspaceId: string, type: string) {
  const def = requireDefinition(type);
  const list = await listConnectors(db, workspaceId);
  const view = list.find((v) => v.id === type)!;
  const r = await row(db, workspaceId, type);
  const creds = r ? await readCredentials(db, r.id) : {};
  const granted = (r?.scopesGranted as string[]) ?? [];
  const required = def.requiredScopes ?? def.permissions?.map((p) => p.scope) ?? [];
  const usage = await db
    .select()
    .from(connectorUsage)
    .where(
      and(
        eq(connectorUsage.workspaceId, workspaceId),
        eq(connectorUsage.connectorType, type),
        eq(connectorUsage.period, periodOf()),
      ),
    );
  const logs = await db
    .select()
    .from(integrationLogs)
    .where(
      and(eq(integrationLogs.workspaceId, workspaceId), eq(integrationLogs.connectorType, type)),
    )
    .orderBy(desc(integrationLogs.createdAt))
    .limit(25);
  return {
    ...view,
    config: (r?.config as Record<string, unknown>) ?? {},
    configFields: Object.entries(def.configSchema.shape).map(([key, s]) => ({
      key,
      ...(def.configLabels?.[key] ?? { label: key }),
      optional: (s as { isOptional?: () => boolean }).isOptional?.() ?? false,
    })),
    credentialFields: def.credentials.map((c) => ({ ...c, isSet: !!creds[c.key] })),
    permissions: (def.permissions ?? []).map((p) => ({ ...p, granted: granted.includes(p.scope) })),
    scopesGranted: granted,
    scopesMissing: required.filter((s) => !granted.includes(s)),
    oauth: def.oauth ? { scopes: def.oauth.scopes } : null,
    dependsOn: def.dependsOn ?? [],
    usage: Object.fromEntries(usage.map((u) => [u.metric, u.count])),
    actions: (def.actions ?? []).map((a) => ({
      name: a.name,
      label: a.label,
      description: a.description,
      write: a.write,
    })),
    logs: logs.map((l) => ({
      id: l.id,
      at: l.createdAt.toISOString(),
      action: l.action,
      method: l.method,
      url: l.url,
      status: l.responseStatus,
      ok: l.ok,
      durationMs: l.durationMs,
      error: l.error,
      requestHeaders: l.requestHeaders,
      requestBody: viewBody(l.requestBody, l.connectorType),
      responseBody: viewBody(l.responseBody, l.connectorType),
    })),
  };
}

/**
 * Signed-in (cookie) API behind the Control Center and Settings > Developer:
 *   /api/connectors/...   list, detail, settings, test, on/off, disconnect, oauth, actions, summary
 *   /api/developer/...    API keys, webhook subscriptions and deliveries, inbound sources and logs, event catalogue
 * View needs integrations.view; every change needs Magnet Admin (integrations.manage / developer.manage). Changes are audit-logged by the services.
 */
import { z } from "zod";
import { getDb } from "../db/client";
import { can, type Capability } from "@/lib/roles";
import {
  connectorDetail,
  ConnectorError,
  disconnect,
  listConnectors,
  runTest,
  saveSettings,
  setEnabled,
} from "../connectors/instance";
import { runConnectorAction } from "../connectors/actions";
import { finishOAuth, startOAuth } from "../connectors/oauth";
import { createApiKey, listApiKeys, revokeApiKey, rotateApiKey } from "../rest/keys";
import {
  createSubscription,
  deleteSubscription,
  emit,
  EVENT_CATALOGUE,
  listDeliveries,
  listSubscriptions,
  processOutbox,
  redeliver,
  updateSubscription,
  WebhookError,
} from "../webhooks/outbound";
import {
  createSource,
  deleteSource,
  InboundError,
  listInboundLog,
  listSources,
  replayLogged,
  updateSource,
} from "../webhooks/inbound";
import { clientIp, currentUser, json, sameOrigin, type SessionUser } from "./http";
import { requestIdFrom, withRequestId, log, errorFields } from "../log";
import { captureError } from "../monitoring/errors";

const mapRule = z.object({
  from: z.string().min(1).max(200),
  to: z.string().min(1).max(100),
  default: z.string().max(200).optional(),
});

async function body<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    throw new ConnectorError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "),
    );
  return parsed.data;
}
function need(user: SessionUser, cap: Capability) {
  if (!can(user.roles, cap)) throw new ConnectorError("Only a Magnet Admin can do that", 403);
}

export async function handleAdminApi(request: Request): Promise<Response> {
  const requestId = requestIdFrom(request);
  return withRequestId(requestId, async () => {
    try {
      const user = await currentUser(request);
      if (!user) return json({ error: "Not signed in" }, { status: 401 });
      const url = new URL(request.url);
      const parts = url.pathname
        .replace(/^\/api\//, "")
        .split("/")
        .filter(Boolean)
        .map(decodeURIComponent);
      const m = request.method;
      if (m !== "GET" && !sameOrigin(request))
        return json({ error: "Request origin not allowed" }, { status: 403 });
      const actor = { userId: user.id, label: user.email, ip: clientIp(request) };
      const db = getDb();
      const ws = user.workspaceId;
      const ok = (v: unknown, status = 200) => json(v, { status });

      if (parts[0] === "connectors") {
        need(user, "integrations.view");
        if (parts.length === 1 && m === "GET")
          return ok({ connectors: await listConnectors(db, ws) });
        if (parts[1] === "summary" && m === "GET") {
          const list = await listConnectors(db, ws);
          const c = (s: string) => list.filter((x) => x.status === s).length;
          return ok({
            total: list.length,
            ok: c("ok"),
            attention: c("error") + c("warning"),
            off: c("off"),
            notSetUp: c("not_set_up"),
            broken: list
              .filter((x) => x.status === "error" || x.status === "warning")
              .map((x) => ({ id: x.id, name: x.name, status: x.status, lastError: x.lastError })),
          });
        }
        const type = parts[1];
        if (parts.length === 2 && m === "GET") return ok(await connectorDetail(db, ws, type));
        need(user, "integrations.manage");
        if (parts.length === 2 && m === "PUT") {
          const input = await body(
            request,
            z.object({
              config: z.record(z.string(), z.unknown()).optional(),
              credentials: z.record(z.string(), z.string().max(4000)).optional(),
              mode: z.enum(["native", "via_hris"]).optional(),
            }),
          );
          await saveSettings(db, ws, type, actor, input);
          return ok(await connectorDetail(db, ws, type));
        }
        const act = parts[2];
        if (m === "POST" && act === "test") {
          const r = await runTest(db, ws, type, user.id);
          return ok({ result: r, connector: await connectorDetail(db, ws, type) });
        }
        if (m === "POST" && (act === "enable" || act === "disable")) {
          await setEnabled(db, ws, type, act === "enable", actor);
          return ok(await connectorDetail(db, ws, type));
        }
        if (m === "POST" && act === "disconnect") {
          await disconnect(db, ws, type, actor);
          return ok(await connectorDetail(db, ws, type));
        }
        if (m === "POST" && act === "oauth") return ok(await startOAuth(db, ws, type, user.id));
        if (m === "POST" && act === "actions" && parts[3]) {
          const input = await body(
            request,
            z.object({
              input: z.record(z.string(), z.unknown()).default({}),
              dry_run: z.boolean().default(true),
            }),
          );
          return ok({
            result: await runConnectorAction(db, ws, type, parts[3], input.input, {
              dryRun: input.dry_run,
              userId: user.id,
              label: user.email,
            }),
          });
        }
      }

      if (
        parts[0] === "integrations" &&
        parts[1] === "oauth" &&
        parts[2] === "callback" &&
        m === "GET"
      ) {
        need(user, "integrations.manage");
        try {
          const r = await finishOAuth(
            db,
            ws,
            url.searchParams.get("state") ?? "",
            url.searchParams.get("code") ?? "",
            actor.ip,
          );
          return new Response(null, {
            status: 302,
            headers: { location: `/integrations/${r.type}` },
          });
        } catch (e) {
          return new Response(null, {
            status: 302,
            headers: {
              location: `/integrations?error=${encodeURIComponent(e instanceof Error ? e.message : "Sign-in failed")}`,
            },
          });
        }
      }

      if (parts[0] === "developer") {
        need(user, "developer.manage");
        const [, area, id, sub, sub2] = parts;
        if (area === "events" && m === "GET") return ok({ events: EVENT_CATALOGUE });
        if (area === "keys") {
          if (!id && m === "GET") return ok({ keys: await listApiKeys(db, ws) });
          if (!id && m === "POST") {
            const i = await body(
              request,
              z.object({
                name: z.string().trim().min(1).max(80),
                scopes: z.array(z.enum(["read", "write"])).min(1),
                rateLimitPerMin: z.number().int().min(1).max(6000).optional(),
                expiresInDays: z.number().int().min(1).max(730).optional(),
              }),
            );
            const r = await createApiKey(db, ws, actor as never, {
              name: i.name,
              scopes: i.scopes,
              rateLimitPerMin: i.rateLimitPerMin,
              expiresAt: i.expiresInDays
                ? new Date(Date.now() + i.expiresInDays * 86_400_000)
                : null,
            });
            return ok({ key: r.key, plaintext: r.plaintext }, 201);
          }
          if (id && sub === "rotate" && m === "POST") {
            const r = await rotateApiKey(db, ws, id, actor as never);
            return r
              ? ok({ key: r.key, plaintext: r.plaintext })
              : ok({ error: "No such key" }, 404);
          }
          if (id && m === "DELETE") {
            const r = await revokeApiKey(db, ws, id, actor as never);
            return r ? ok({ key: r }) : ok({ error: "No such key" }, 404);
          }
        }
        if (area === "webhooks") {
          if (id === "subscriptions") {
            if (!sub && m === "GET") return ok({ subscriptions: await listSubscriptions(db, ws) });
            if (!sub && m === "POST") {
              const i = await body(
                request,
                z.object({
                  url: z.string().max(500),
                  events: z.array(z.string()).min(1),
                  description: z.string().max(200).optional(),
                  includeSensitive: z.boolean().optional(),
                }),
              );
              return ok(await createSubscription(db, ws, actor, i), 201);
            }
            if (sub && !sub2 && m === "PATCH") {
              const i = await body(
                request,
                z.object({
                  url: z.string().max(500).optional(),
                  events: z.array(z.string()).min(1).optional(),
                  description: z.string().max(200).optional(),
                  enabled: z.boolean().optional(),
                  includeSensitive: z.boolean().optional(),
                }),
              );
              return ok({ subscription: await updateSubscription(db, ws, sub, actor, i) });
            }
            if (sub && !sub2 && m === "DELETE") {
              await deleteSubscription(db, ws, sub, actor);
              return ok({ ok: true });
            }
            if (sub && sub2 === "test" && m === "POST") {
              await emit(db, ws, "webhook.test", {
                subscription_id: sub,
                message: "Test event from Magnet",
              });
              return ok({ queued: true, processed: await processOutbox(db) });
            }
          }
          if (id === "deliveries") {
            if (!sub && m === "GET")
              return ok({
                deliveries: await listDeliveries(
                  db,
                  ws,
                  url.searchParams.get("subscription") ?? undefined,
                ),
              });
            if (sub && sub2 === "redeliver" && m === "POST") {
              const r = await redeliver(db, ws, sub, actor);
              return ok({ ...r, processed: await processOutbox(db) });
            }
          }
          if (id === "sources") {
            if (!sub && m === "GET") return ok({ sources: await listSources(db, ws) });
            if (!sub && m === "POST") {
              const i = await body(
                request,
                z.object({
                  name: z.string().trim().min(1).max(80),
                  targetEvent: z.string().optional(),
                  mapper: z.array(mapRule).max(50).optional(),
                  hmac: z.boolean().optional(),
                }),
              );
              return ok(await createSource(db, ws, actor, i), 201);
            }
            if (sub && !sub2 && m === "PATCH") {
              const i = await body(
                request,
                z.object({
                  name: z.string().trim().min(1).max(80).optional(),
                  mapper: z.array(mapRule).max(50).optional(),
                  enabled: z.boolean().optional(),
                  targetEvent: z.string().optional(),
                }),
              );
              return ok({ source: await updateSource(db, ws, sub, actor, i) });
            }
            if (sub && !sub2 && m === "DELETE") {
              await deleteSource(db, ws, sub, actor);
              return ok({ ok: true });
            }
            if (sub && sub2 === "log" && m === "GET")
              return ok({ log: await listInboundLog(db, ws, sub) });
          }
          if (id === "log" && sub && parts[4] === "replay" && m === "POST") {
            const r = await replayLogged(db, ws, sub, actor);
            return ok(r.body, r.status);
          }
        }
      }
      return json({ error: "Not found" }, { status: 404 });
    } catch (e) {
      if (e instanceof ConnectorError || e instanceof WebhookError || e instanceof InboundError)
        return json({ error: e.message }, { status: e.status });
      log.error("admin api error", errorFields(e));
      captureError(e, { requestId });
      return json({ error: "Something went wrong. The error has been logged." }, { status: 500 });
    }
  });
}

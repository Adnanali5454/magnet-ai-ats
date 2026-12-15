/** Connector actions: one way to run them, used by the API, automations (later) and MCP (registerConnectorActionTools). */
import type { Db } from "../db/client";
import { writeAudit } from "../services/audit";
import { bumpUsage } from "./usage";
import { buildContext, ConnectorError, requireDefinition } from "./instance";
import { allDefinitions } from "./registry";
import { connectors } from "../db/schema";
import { and, eq } from "drizzle-orm";

export async function runConnectorAction(
  db: Db,
  workspaceId: string,
  type: string,
  action: string,
  input: unknown,
  opts: { dryRun: boolean; userId?: string | null; label?: string },
) {
  const def = requireDefinition(type);
  const a = def.actions?.find((x) => x.name === action);
  if (!a) throw new ConnectorError(`${def.name} has no action ${action}`, 404);
  const [row] = await db
    .select()
    .from(connectors)
    .where(and(eq(connectors.workspaceId, workspaceId), eq(connectors.type, type)));
  if (!opts.dryRun && !row?.enabled) throw new ConnectorError(`${def.name} is switched off`, 409);
  const parsed = a.input.safeParse(input ?? {});
  if (!parsed.success)
    throw new ConnectorError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "),
    );
  const ctx = await buildContext(db, workspaceId, type, opts.userId);
  const result = await a.run(ctx, parsed.data, { dryRun: opts.dryRun });
  if (a.write && !opts.dryRun) {
    await bumpUsage(db, workspaceId, type, "messages");
    await writeAudit(db, {
      workspaceId,
      actorUserId: opts.userId,
      actorLabel: opts.label,
      action: "connector.action_run",
      entityType: "connector",
      entityId: row?.id,
      after: { type, action },
    });
  }
  return result;
}

/** Connector actions as plain descriptors (name, schema, write flag) for MCP and automation catalogues. */
export function connectorActionCatalogue() {
  return allDefinitions().flatMap((d) =>
    (d.actions ?? []).map((a) => ({ connector: d.id, connectorName: d.name, ...a })),
  );
}

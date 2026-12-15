import type { Db } from "../db/client";
import type { KeyAuth } from "../rest/keys";
import { E, type Actor } from "./ctx";

/** The acting person for an API key, MCP connection or web session. A key that is not tied to a person cannot use ATS data. */
export function actorFromAuth(
  db: Db,
  auth: KeyAuth,
  via: "api" | "mcp" | "web" = "api",
  ip?: string | null,
): Actor {
  if (!auth.user)
    throw E.forbidden("This key is not linked to a person, so it cannot use hiring data");
  return {
    db,
    workspaceId: auth.workspaceId,
    userId: auth.user.id,
    email: auth.user.email,
    name: auth.user.name,
    roles: auth.user.roles,
    label: via === "web" ? auth.user.email : `${via}:${auth.keyName} (${auth.user.email})`,
    ip,
  };
}

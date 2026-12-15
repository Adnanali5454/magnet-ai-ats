/** OAuth 2.0 authorization code flow with PKCE for connectors. State is kept in the settings table for 10 minutes and used once. */
import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { connectors, settings } from "../db/schema";
import { appUrl } from "../env";
import { writeAudit } from "../services/audit";
import { buildContext, ConnectorError, requireDefinition } from "./instance";

export const oauthRedirectUri = () => `${appUrl()}/api/integrations/oauth/callback`;
const key = (state: string) => `oauth_state:${state}`;

export async function startOAuth(
  db: Db,
  workspaceId: string,
  type: string,
  userId: string,
): Promise<{ url: string }> {
  const def = requireDefinition(type);
  if (!def.oauth) throw new ConnectorError(`${def.name} does not use a sign-in button`);
  const state = randomBytes(24).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  await db.insert(settings).values({
    workspaceId,
    key: key(state),
    value: JSON.stringify({ type, verifier, userId, exp: Date.now() + 600_000 }),
    isSecret: false,
  });
  const ctx = await buildContext(db, workspaceId, type, userId);
  return {
    url: def.oauth.authorizeUrl(ctx, {
      state,
      redirectUri: oauthRedirectUri(),
      codeChallenge: challenge,
    }),
  };
}

export async function finishOAuth(
  db: Db,
  workspaceId: string,
  state: string,
  code: string,
  ip?: string | null,
) {
  const [row] = await db
    .select()
    .from(settings)
    .where(eq(settings.key, key(state)));
  if (!row || row.workspaceId !== workspaceId)
    throw new ConnectorError("This sign-in link is not valid. Start again.");
  await db.delete(settings).where(eq(settings.id, row.id)); // single use
  const st = JSON.parse(row.value) as {
    type: string;
    verifier: string;
    userId: string;
    exp: number;
  };
  if (st.exp < Date.now()) throw new ConnectorError("This sign-in link expired. Start again.");
  const def = requireDefinition(st.type);
  const ctx = await buildContext(db, workspaceId, st.type, st.userId);
  const r = await def.oauth!.exchange(ctx, {
    code,
    redirectUri: oauthRedirectUri(),
    codeVerifier: st.verifier,
  });
  if (ctx.connectorId)
    await db
      .update(connectors)
      .set({ account: r.account ?? null, scopesGranted: r.scopes ?? [] })
      .where(eq(connectors.id, ctx.connectorId));
  await writeAudit(db, {
    workspaceId,
    actorUserId: st.userId,
    action: "connector.oauth_connected",
    entityType: "connector",
    entityId: ctx.connectorId ?? undefined,
    ip,
    after: { type: st.type, scopes: r.scopes },
  });
  return { type: st.type };
}

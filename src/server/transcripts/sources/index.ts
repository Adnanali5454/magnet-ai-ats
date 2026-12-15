/**
 * Source registry. `getSource(db, ws, id)` builds the adapter on the connector credentials (decrypted on the server, every call logged and
 * masked by the connector fetch). A source is used only while its connector is switched on in the Control Center: off until keys.
 * Tests replace the factory with `setSourceFactory` and stub fetch.
 */
import { and, eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import { connectors } from "../../db/schema";
import { buildContext } from "../../connectors/instance";
import { graphToken } from "../../connectors/definitions/microsoft_365";
import { googleAccessToken } from "../../connectors/definitions/google_workspace";
import { googleDelegatedToken } from "./google-auth";
import { LmsSource } from "./lms";
import { MEET_SCOPE, MeetSource } from "./meet";
import { TeamsSource } from "./teams";
import type { TranscriptSource, TranscriptSourceId } from "../types";

export const CONNECTOR_OF: Record<Exclude<TranscriptSourceId, "upload">, string> = {
  meet: "google_workspace",
  teams: "microsoft_365",
  lms: "lms",
};

export async function connectorOn(db: Db, workspaceId: string, type: string): Promise<boolean> {
  const [r] = await db
    .select({ enabled: connectors.enabled })
    .from(connectors)
    .where(and(eq(connectors.workspaceId, workspaceId), eq(connectors.type, type)));
  return !!r?.enabled;
}

export type SourceFactory = (
  db: Db,
  workspaceId: string,
  id: Exclude<TranscriptSourceId, "upload">,
) => Promise<TranscriptSource | null>;

const real: SourceFactory = async (db, workspaceId, id) => {
  if (!(await connectorOn(db, workspaceId, CONNECTOR_OF[id]))) return null;
  const ctx = await buildContext(db, workspaceId, CONNECTOR_OF[id]);
  const http = (url: string, init: RequestInit, action: string) => ctx.fetch(url, init, { action });
  if (id === "meet")
    return new MeetSource(http, () =>
      ctx.credentials.service_account_json
        ? googleDelegatedToken(ctx, MEET_SCOPE)
        : googleAccessToken(ctx),
    );
  if (id === "teams") return new TeamsSource(http, () => graphToken(ctx));
  return new LmsSource(http, {
    baseUrl: ctx.config.baseUrl as string | undefined,
    transcriptsPath: ctx.config.transcriptsPath as string | undefined,
    apiKey: ctx.credentials.api_key,
  });
};
let factory: SourceFactory = real;
export const setSourceFactory = (f: SourceFactory | null) => (factory = f ?? real);
export const getSource: SourceFactory = (db, ws, id) => factory(db, ws, id);

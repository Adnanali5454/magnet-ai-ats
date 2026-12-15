/**
 * Calendar provider registry. `calendarProvider(db, ws, id)` builds an adapter on the connector credentials (decrypted on the server,
 * calls logged and masked by the connector fetch). Tests replace the factory with `setCalendarFactory` and stub fetch.
 */
import type { Db } from "../db/client";
import { buildContext } from "../connectors/instance";
import { graphToken } from "../connectors/definitions/microsoft_365";
import { googleAccessToken } from "../connectors/definitions/google_workspace";
import { LmsRooms } from "./lms-room";
import { GoogleCalendar } from "./google";
import { ManualLink } from "./manual";
import { MicrosoftCalendar } from "./microsoft";
import type { CalendarProvider, Http } from "./types";

export type ProviderId = CalendarProvider["id"];
export const PROVIDER_IDS: readonly ProviderId[] = [
  "manual",
  "microsoft_teams",
  "google_meet",
  "lms",
];
export const PROVIDER_LABELS: Record<ProviderId, string> = {
  manual: "Manual link",
  microsoft_teams: "Microsoft Teams",
  google_meet: "Google Meet",
  lms: "LMS live room",
};

export type CalendarFactory = (
  db: Db,
  workspaceId: string,
  id: ProviderId,
) => Promise<CalendarProvider>;

const real: CalendarFactory = async (db, workspaceId, id) => {
  if (id === "manual") return new ManualLink();
  if (id === "microsoft_teams") {
    const ctx = await buildContext(db, workspaceId, "microsoft_365");
    const http: Http = (url, init, action) => ctx.fetch(url, init, { action });
    return new MicrosoftCalendar(http, () => graphToken(ctx));
  }
  if (id === "google_meet") {
    const ctx = await buildContext(db, workspaceId, "google_workspace");
    const http: Http = (url, init, action) => ctx.fetch(url, init, { action });
    return new GoogleCalendar(http, () => googleAccessToken(ctx));
  }
  const ctx = await buildContext(db, workspaceId, "lms");
  const http: Http = (url, init, action) => ctx.fetch(url, init, { action });
  return new LmsRooms(http, {
    baseUrl: ctx.config.baseUrl as string | undefined,
    roomsPath: ctx.config.roomsPath as string | undefined,
    apiKey: ctx.credentials.api_key,
  });
};

let factory: CalendarFactory = real;
export const setCalendarFactory = (f: CalendarFactory | null) => (factory = f ?? real);
export const calendarProvider: CalendarFactory = (db, ws, id) => factory(db, ws, id);

/** Which account's calendar creates the event for a provider: Google always uses the interview account's own calendar. */
export function organizerFor(provider: ProviderId, leadCalendarEmail: string | null): string {
  if (provider === "google_meet") return "primary";
  return leadCalendarEmail ?? "";
}
export { LmsRooms, GoogleCalendar, ManualLink, MicrosoftCalendar };
export * from "./types";
export * from "./tz";

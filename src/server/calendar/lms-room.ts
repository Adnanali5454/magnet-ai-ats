/**
 * LMS (LiveKit) room adapter, through the LMS connector contract. It only makes a room link; it has no calendar, so
 * free/busy is empty. The LMS room endpoint is NOT verified (the connector says so): it is built behind the connector setting
 * `roomsPath` and refuses to run until an admin sets it. The request to the LMS team is in docs/requests/lms-for-magnet.md.
 * Expected contract (to confirm with the LMS repo): POST {baseUrl}{roomsPath} {title,starts_at,ends_at,recording,external_ref}
 * answers {id, join_url}; DELETE {baseUrl}{roomsPath}/{id} closes it.
 */
import {
  CalendarError,
  jsonOrThrow,
  type CalendarProvider,
  type EventInput,
  type EventPatch,
  type EventRef,
  type EventResult,
  type Http,
} from "./types";

export class LmsRooms implements CalendarProvider {
  id = "lms" as const;
  label = "LMS live room";
  supportsFreeBusy = false;
  constructor(
    private http: Http,
    private cfg: { baseUrl?: string; roomsPath?: string; apiKey?: string },
  ) {}

  private base() {
    if (!this.cfg.baseUrl || !this.cfg.roomsPath || !this.cfg.apiKey)
      throw new CalendarError(
        "LMS rooms are not set up: add the LMS address, API key and rooms path in Integrations (see docs/requests/lms-for-magnet.md).",
        400,
      );
    return `${this.cfg.baseUrl.replace(/\/$/, "")}${this.cfg.roomsPath}`;
  }
  private call(url: string, init: RequestInit, action: string) {
    return this.http(
      url,
      {
        ...init,
        headers: {
          authorization: `Bearer ${this.cfg.apiKey}`,
          "content-type": "application/json",
          ...(init.headers as Record<string, string> | undefined),
        },
      },
      action,
    );
  }

  async freeBusy(emails: string[]) {
    return Object.fromEntries(emails.map((e) => [e.toLowerCase(), []]));
  }
  async createEvent(i: EventInput): Promise<EventResult> {
    const res = await this.call(
      this.base(),
      {
        method: "POST",
        body: JSON.stringify({
          title: i.subject,
          starts_at: i.start.toISOString(),
          ends_at: i.end.toISOString(),
          recording: !!i.recording,
          external_ref: i.idempotencyKey,
        }),
      },
      "lms_create_room",
    );
    const b = await jsonOrThrow<{ id?: string; join_url?: string; url?: string }>(
      res,
      "Creating the live room",
    );
    const url = b.join_url ?? b.url;
    if (!b.id || !url) throw new CalendarError("The LMS did not return a room id and link");
    return { externalId: b.id, meetingUrl: url };
  }
  async updateEvent(ref: EventRef, p: EventPatch): Promise<EventResult> {
    const res = await this.call(
      `${this.base()}/${encodeURIComponent(ref.externalId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          title: p.subject,
          starts_at: p.start?.toISOString(),
          ends_at: p.end?.toISOString(),
        }),
      },
      "lms_update_room",
    );
    const b = await jsonOrThrow<{ id?: string; join_url?: string; url?: string }>(
      res,
      "Updating the live room",
    );
    return { externalId: b.id ?? ref.externalId, meetingUrl: b.join_url ?? b.url ?? null };
  }
  async cancelEvent(ref: EventRef) {
    const res = await this.call(
      `${this.base()}/${encodeURIComponent(ref.externalId)}`,
      { method: "DELETE" },
      "lms_close_room",
    );
    await jsonOrThrow(res, "Closing the live room", [404]);
  }
  async getEvent(ref: EventRef) {
    const res = await this.call(
      `${this.base()}/${encodeURIComponent(ref.externalId)}`,
      { method: "GET" },
      "lms_get_room",
    );
    if (res.status === 404) return { externalId: ref.externalId, status: "cancelled" };
    const b = await jsonOrThrow<{ id?: string; join_url?: string; url?: string }>(
      res,
      "Reading the live room",
    );
    return {
      externalId: b.id ?? ref.externalId,
      meetingUrl: b.join_url ?? b.url ?? null,
      status: "confirmed",
    };
  }
}

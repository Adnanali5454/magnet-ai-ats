/**
 * Google Calendar adapter with Meet links. Interviews are created from the owner's interviews@example.com account (example.com
 * Workspace, a different domain from the example.com Microsoft tenant) using the OAuth grant stored in the Google Workspace connector,
 * so Meet recordings and transcripts belong to that account (plan 1A row 9). calendarId "primary" is that account's calendar.
 * Idempotency: the event id is derived from the interview key (lowercase hex is valid Google event id syntax); a 409 means it exists and is read back.
 * Endpoints: calendar/v3 freeBusy, calendars/{id}/events (conferenceDataVersion=1). Fixtures only in tests.
 */
import { createHash } from "node:crypto";
import {
  jsonOrThrow,
  type BusyBlock,
  type CalendarProvider,
  type EventInput,
  type EventPatch,
  type EventRef,
  type EventResult,
  type Http,
} from "./types";

const API = "https://www.googleapis.com/calendar/v3";
const eventId = (key: string) => createHash("sha256").update(key).digest("hex").slice(0, 40);

interface GEvent {
  id: string;
  status?: string;
  hangoutLink?: string;
  start?: { dateTime?: string };
  end?: { dateTime?: string };
  conferenceData?: {
    createRequest?: { status?: { statusCode?: string } };
    entryPoints?: { entryPointType: string; uri: string }[];
  };
}
const meetUrl = (e: GEvent) =>
  e.hangoutLink ??
  e.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri ??
  null;
const dt = (d: Date, tz: string) => ({ dateTime: d.toISOString(), timeZone: tz });

export class GoogleCalendar implements CalendarProvider {
  id = "google_meet" as const;
  label = "Google Meet";
  supportsFreeBusy = true;
  constructor(
    private http: Http,
    private getToken: () => Promise<string>,
  ) {}

  private async call(url: string, init: RequestInit, action: string) {
    const token = await this.getToken();
    return this.http(
      url,
      {
        ...init,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          ...(init.headers as Record<string, string> | undefined),
        },
      },
      action,
    );
  }

  async freeBusy(emails: string[], from: Date, to: Date) {
    const out: Record<string, BusyBlock[]> = {};
    for (const e of emails) out[e.toLowerCase()] = [];
    if (!emails.length) return out;
    const res = await this.call(
      `${API}/freeBusy`,
      {
        method: "POST",
        body: JSON.stringify({
          timeMin: from.toISOString(),
          timeMax: to.toISOString(),
          timeZone: "UTC",
          items: emails.map((id) => ({ id })),
        }),
      },
      "calendar_free_busy",
    );
    const b = await jsonOrThrow<{
      calendars?: Record<string, { busy?: { start: string; end: string }[]; errors?: unknown[] }>;
    }>(res, "Reading Google free/busy");
    for (const [id, c] of Object.entries(b.calendars ?? {})) {
      if (c.errors?.length) {
        // one unreadable mailbox must not hide the others: it is left out, which callers read as "availability unknown"
        delete out[id.toLowerCase()];
        continue;
      }
      out[id.toLowerCase()] = (c.busy ?? []).map((x) => ({
        start: new Date(x.start),
        end: new Date(x.end),
      }));
    }
    return out;
  }

  async createEvent(i: EventInput): Promise<EventResult> {
    const cal = encodeURIComponent(i.organizer || "primary");
    const id = eventId(i.idempotencyKey);
    const res = await this.call(
      `${API}/calendars/${cal}/events?conferenceDataVersion=1&sendUpdates=all`,
      {
        method: "POST",
        body: JSON.stringify({
          id,
          summary: i.subject,
          description: i.body,
          location: i.location,
          start: dt(i.start, i.timezone),
          end: dt(i.end, i.timezone),
          attendees: i.attendees.map((a) => ({ email: a.email, displayName: a.name })),
          conferenceData: i.online
            ? {
                createRequest: {
                  requestId: id,
                  conferenceSolutionKey: { type: "hangoutsMeet" },
                },
              }
            : undefined,
        }),
      },
      "calendar_create_event",
    );
    if (res.status === 409) {
      // already created by an earlier try with the same key
      const got = await this.getEvent({ externalId: id, organizer: i.organizer || "primary" });
      return { externalId: id, meetingUrl: got.meetingUrl ?? null };
    }
    const ev = await jsonOrThrow<GEvent>(res, "Creating the Meet event");
    const url = meetUrl(ev);
    return {
      externalId: ev.id ?? id,
      meetingUrl: url,
      pending:
        i.online && !url && ev.conferenceData?.createRequest?.status?.statusCode === "pending",
    };
  }

  async updateEvent(ref: EventRef, p: EventPatch): Promise<EventResult> {
    const tz = p.timezone ?? "UTC";
    const res = await this.call(
      `${API}/calendars/${encodeURIComponent(ref.organizer || "primary")}/events/${encodeURIComponent(ref.externalId)}?sendUpdates=all&conferenceDataVersion=1`,
      {
        method: "PATCH",
        body: JSON.stringify({
          summary: p.subject,
          description: p.body,
          location: p.location,
          start: p.start ? dt(p.start, tz) : undefined,
          end: p.end ? dt(p.end, tz) : undefined,
          attendees: p.attendees?.map((a) => ({ email: a.email, displayName: a.name })),
        }),
      },
      "calendar_update_event",
    );
    const ev = await jsonOrThrow<GEvent>(res, "Updating the Meet event");
    return { externalId: ev.id ?? ref.externalId, meetingUrl: meetUrl(ev) };
  }

  async cancelEvent(ref: EventRef) {
    const res = await this.call(
      `${API}/calendars/${encodeURIComponent(ref.organizer || "primary")}/events/${encodeURIComponent(ref.externalId)}?sendUpdates=all`,
      { method: "DELETE" },
      "calendar_cancel_event",
    );
    await jsonOrThrow(res, "Cancelling the Meet event", [404, 410]);
  }

  async getEvent(ref: EventRef) {
    const res = await this.call(
      `${API}/calendars/${encodeURIComponent(ref.organizer || "primary")}/events/${encodeURIComponent(ref.externalId)}`,
      { method: "GET" },
      "calendar_get_event",
    );
    if (res.status === 404 || res.status === 410)
      return { externalId: ref.externalId, status: "cancelled" };
    const ev = await jsonOrThrow<GEvent>(res, "Reading the Meet event");
    return {
      externalId: ev.id,
      meetingUrl: meetUrl(ev),
      status: ev.status ?? "confirmed",
      start: ev.start?.dateTime ? new Date(ev.start.dateTime) : undefined,
      end: ev.end?.dateTime ? new Date(ev.end.dateTime) : undefined,
    };
  }
}

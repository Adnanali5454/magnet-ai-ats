/**
 * Microsoft Graph calendar adapter. Teams meetings are created as calendar events with isOnlineMeeting (not the bare onlineMeetings API),
 * so the meeting belongs to the organizer's calendar and transcripts can be fetched later (plan 7.9). Endpoints: users/{id}/calendar/getSchedule,
 * users/{id}/events (POST, PATCH, GET), events/{id}/cancel. `transactionId` makes event creation idempotent.
 * Tested against recorded fixtures only (tests/fixtures/calendar). The tenant is the Microsoft 365 connector's tenant (example.com).
 */
import {
  CalendarError,
  jsonOrThrow,
  type BusyBlock,
  type CalendarProvider,
  type EventInput,
  type EventPatch,
  type EventRef,
  type EventResult,
  type Http,
} from "./types";

const GRAPH = "https://graph.microsoft.com/v1.0";
const user = (u: string) => `${GRAPH}/users/${encodeURIComponent(u)}`;
const graphTime = (d: Date) => ({ dateTime: d.toISOString().replace("Z", ""), timeZone: "UTC" });
const parseGraph = (t: { dateTime: string; timeZone?: string }) =>
  new Date(/Z$|[+-]\d\d:\d\d$/.test(t.dateTime) ? t.dateTime : `${t.dateTime}Z`);

interface GraphEvent {
  id: string;
  isCancelled?: boolean;
  onlineMeeting?: { joinUrl?: string } | null;
  start?: { dateTime: string; timeZone?: string };
  end?: { dateTime: string; timeZone?: string };
}

export class MicrosoftCalendar implements CalendarProvider {
  id = "microsoft_teams" as const;
  label = "Microsoft Teams";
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
          prefer: 'outlook.timezone="UTC"',
          ...(init.headers as Record<string, string> | undefined),
        },
      },
      action,
    );
  }

  async freeBusy(emails: string[], from: Date, to: Date, organizer?: string) {
    const out: Record<string, BusyBlock[]> = {};
    for (const e of emails) out[e.toLowerCase()] = [];
    if (!emails.length) return out;
    const res = await this.call(
      `${user(organizer ?? emails[0])}/calendar/getSchedule`,
      {
        method: "POST",
        body: JSON.stringify({
          schedules: emails,
          startTime: graphTime(from),
          endTime: graphTime(to),
          availabilityViewInterval: 15,
        }),
      },
      "calendar_free_busy",
    );
    const b = await jsonOrThrow<{
      value?: {
        scheduleId: string;
        error?: unknown;
        scheduleItems?: {
          status: string;
          start: { dateTime: string };
          end: { dateTime: string };
        }[];
      }[];
    }>(res, "Reading Microsoft free/busy");
    for (const s of b.value ?? []) {
      if (s.error) {
        // left out of the answer: callers read a missing mailbox as "availability unknown"
        delete out[s.scheduleId.toLowerCase()];
        continue;
      }
      out[s.scheduleId.toLowerCase()] = (s.scheduleItems ?? [])
        .filter((i) => i.status !== "free" && i.status !== "workingElsewhere")
        .map((i) => ({ start: parseGraph(i.start), end: parseGraph(i.end) }));
    }
    return out;
  }

  async createEvent(i: EventInput): Promise<EventResult> {
    const res = await this.call(
      `${user(i.organizer)}/events`,
      {
        method: "POST",
        body: JSON.stringify({
          subject: i.subject,
          body: { contentType: "text", content: i.body ?? "" },
          start: graphTime(i.start),
          end: graphTime(i.end),
          location: i.location ? { displayName: i.location } : undefined,
          attendees: i.attendees.map((a) => ({
            emailAddress: { address: a.email, name: a.name },
            type: "required",
          })),
          isOnlineMeeting: i.online,
          onlineMeetingProvider: i.online ? "teamsForBusiness" : undefined,
          allowNewTimeProposals: false,
          transactionId: i.idempotencyKey.slice(0, 120),
        }),
      },
      "calendar_create_event",
    );
    const ev = await jsonOrThrow<GraphEvent>(res, "Creating the Teams event");
    if (!ev.id) throw new CalendarError("Microsoft did not return an event id");
    return { externalId: ev.id, meetingUrl: ev.onlineMeeting?.joinUrl ?? null };
  }

  async updateEvent(ref: EventRef, p: EventPatch): Promise<EventResult> {
    const res = await this.call(
      `${user(ref.organizer)}/events/${encodeURIComponent(ref.externalId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          subject: p.subject,
          body: p.body !== undefined ? { contentType: "text", content: p.body } : undefined,
          start: p.start ? graphTime(p.start) : undefined,
          end: p.end ? graphTime(p.end) : undefined,
          location: p.location ? { displayName: p.location } : undefined,
          attendees: p.attendees?.map((a) => ({
            emailAddress: { address: a.email, name: a.name },
            type: "required",
          })),
        }),
      },
      "calendar_update_event",
    );
    const ev = await jsonOrThrow<GraphEvent>(res, "Updating the Teams event");
    return { externalId: ev.id ?? ref.externalId, meetingUrl: ev.onlineMeeting?.joinUrl ?? null };
  }

  async cancelEvent(ref: EventRef, reason?: string) {
    const res = await this.call(
      `${user(ref.organizer)}/events/${encodeURIComponent(ref.externalId)}/cancel`,
      { method: "POST", body: JSON.stringify({ comment: reason ?? "Interview cancelled" }) },
      "calendar_cancel_event",
    );
    // 404 means it is already gone: cancelling twice is fine
    await jsonOrThrow(res, "Cancelling the Teams event", [404]);
  }

  async getEvent(ref: EventRef) {
    const res = await this.call(
      `${user(ref.organizer)}/events/${encodeURIComponent(ref.externalId)}`,
      { method: "GET" },
      "calendar_get_event",
    );
    if (res.status === 404) return { externalId: ref.externalId, status: "cancelled" };
    const ev = await jsonOrThrow<GraphEvent>(res, "Reading the Teams event");
    return {
      externalId: ev.id,
      meetingUrl: ev.onlineMeeting?.joinUrl ?? null,
      status: ev.isCancelled ? "cancelled" : "confirmed",
      start: ev.start ? parseGraph(ev.start) : undefined,
      end: ev.end ? parseGraph(ev.end) : undefined,
    };
  }
}

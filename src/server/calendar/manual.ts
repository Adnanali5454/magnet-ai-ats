/** Manual link provider: no calendar, no external calls. The recruiter types a link (or a place) and Magnet keeps it. */
import type { CalendarProvider, EventInput, EventRef, EventResult } from "./types";

export class ManualLink implements CalendarProvider {
  id = "manual" as const;
  label = "Manual link";
  supportsFreeBusy = false;
  async freeBusy(emails: string[]) {
    return Object.fromEntries(emails.map((e) => [e.toLowerCase(), []]));
  }
  async createEvent(i: EventInput): Promise<EventResult> {
    return { externalId: `manual:${i.idempotencyKey}`, meetingUrl: i.manualUrl ?? null };
  }
  async updateEvent(ref: EventRef): Promise<EventResult> {
    return { externalId: ref.externalId };
  }
  async cancelEvent() {}
  async getEvent(ref: EventRef) {
    return { externalId: ref.externalId, status: "confirmed" };
  }
}

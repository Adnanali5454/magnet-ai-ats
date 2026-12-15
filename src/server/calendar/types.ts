/** The calendar provider contract (plan 7.8). Adapters: Microsoft Graph (Teams), Google Calendar (Meet), LMS rooms, manual link. */
export interface BusyBlock {
  start: Date;
  end: Date;
}
export interface Attendee {
  email: string;
  name?: string;
}
export interface EventInput {
  /** calendar owner: a mailbox for Graph, a calendar id ("primary") for Google, ignored by others */
  organizer: string;
  subject: string;
  body?: string;
  start: Date;
  end: Date;
  timezone: string;
  attendees: Attendee[];
  /** physical place for onsite interviews */
  location?: string;
  /** ask the provider for a video link (Teams, Meet, room) */
  online: boolean;
  /** same key twice must not create two events */
  idempotencyKey: string;
  /** manual provider: the link the recruiter typed */
  manualUrl?: string;
  recording?: boolean;
}
export interface EventPatch {
  subject?: string;
  body?: string;
  start?: Date;
  end?: Date;
  timezone?: string;
  attendees?: Attendee[];
  location?: string;
}
export interface EventResult {
  externalId: string;
  meetingUrl?: string | null;
  /** true when the provider has not finished creating the video link yet (Google can answer "pending") */
  pending?: boolean;
}
export interface EventRef {
  externalId: string;
  organizer: string;
}
export interface CalendarProvider {
  id: "manual" | "microsoft_teams" | "google_meet" | "lms";
  label: string;
  /** true when freeBusy answers from a real calendar */
  supportsFreeBusy: boolean;
  /** busy blocks per mailbox, between from and to. A mailbox that could not be read is missing from the answer (availability unknown). */
  freeBusy(
    emails: string[],
    from: Date,
    to: Date,
    organizer?: string,
  ): Promise<Record<string, BusyBlock[]>>;
  createEvent(input: EventInput): Promise<EventResult>;
  updateEvent(ref: EventRef, patch: EventPatch): Promise<EventResult>;
  cancelEvent(ref: EventRef, reason?: string): Promise<void>;
  getEvent(ref: EventRef): Promise<{
    externalId: string;
    meetingUrl?: string | null;
    status: string;
    start?: Date;
    end?: Date;
  }>;
}

/** fetch as the adapters use it: a logging fetch from a connector in production, a stub in tests. */
export type Http = (url: string, init: RequestInit, action: string) => Promise<Response>;

export class CalendarError extends Error {
  constructor(
    message: string,
    public status?: number,
    public retryable = false,
  ) {
    super(message);
  }
}

export async function jsonOrThrow<T = Record<string, unknown>>(
  res: Response,
  what: string,
  okStatuses: number[] = [],
): Promise<T> {
  if (res.status >= 400 && !okStatuses.includes(res.status)) {
    const retry = res.status === 429 || res.status >= 500;
    const hint =
      res.status === 401 || res.status === 403
        ? " The account may lack calendar permission: reconnect it in Integrations."
        : "";
    throw new CalendarError(`${what} failed (HTTP ${res.status}).${hint}`, res.status, retry);
  }
  try {
    return (await res.json()) as T;
  } catch {
    return {} as T;
  }
}

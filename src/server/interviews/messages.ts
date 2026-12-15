/**
 * Messages about an interview to the candidate, through the candidate messaging abstraction (console provider until the email and
 * WhatsApp providers arrive in Phase 6). Sent from queue jobs, never inline in a click. Email is a message about their own application;
 * WhatsApp and SMS only go out with the WhatsApp consent.
 */
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { candidates, consents, interviews, jobs } from "../db/schema";
import { aadCandidate, decField } from "../ats/pii";
import { sendCandidateMessage, type CandidateChannel } from "../messaging/candidate-message";
import { formatSlot } from "../calendar/tz";
import { RECORDING_CONSENT, TYPE_LABELS, type InterviewType } from "@/lib/interviews";
import { openToken, scheduleLink } from "./token";

export type MessageKind =
  | "invite"
  | "confirmation"
  | "rescheduled"
  | "cancelled"
  | "reminder_24h"
  | "reminder_1h"
  | "no_show_followup"
  | "task";

export interface Composed {
  subject: string;
  body: string;
}

export function compose(
  kind: MessageKind,
  d: {
    name: string;
    jobTitle: string;
    type: InterviewType;
    startsAt: Date | null;
    timezone: string;
    meetingUrl: string | null;
    location: string | null;
    manageLink: string | null;
    recording: boolean;
    dueAt?: Date | null;
  },
): Composed {
  const first = d.name.split(" ")[0] || "there";
  const when = d.startsAt ? formatSlot(d.startsAt.getTime(), d.timezone) : "";
  const kindName = TYPE_LABELS[d.type].toLowerCase();
  const where = d.meetingUrl
    ? `Join here: ${d.meetingUrl}`
    : d.location
      ? `Where: ${d.location}`
      : "";
  const manage = d.manageLink ? `To change the time or cancel, use this link: ${d.manageLink}` : "";
  const rec = d.recording
    ? "You agreed that this interview can be recorded. We will ask you again when you join, and you can say no then."
    : "This interview will not be recorded.";
  const lines = (...l: string[]) => l.filter(Boolean).join("\n\n");
  switch (kind) {
    case "invite":
      return {
        subject: `Pick a time for your ${kindName}: ${d.jobTitle}`,
        body: lines(
          `Hi ${first},`,
          `We would like to meet you for the ${d.jobTitle} role. Please pick a time that suits you. It takes less than a minute.`,
          manage,
        ),
      };
    case "confirmation":
      return {
        subject: `Your ${kindName} is booked: ${when}`,
        body: lines(
          `Hi ${first},`,
          `Your ${kindName} for ${d.jobTitle} is booked for ${when}.`,
          where,
          rec,
          manage,
        ),
      };
    case "rescheduled":
      return {
        subject: `New time for your ${kindName}: ${when}`,
        body: lines(
          `Hi ${first},`,
          `Your ${kindName} for ${d.jobTitle} is now ${when}.`,
          where,
          rec,
          manage,
        ),
      };
    case "cancelled":
      return {
        subject: `Your ${kindName} was cancelled`,
        body: lines(
          `Hi ${first},`,
          `Your ${kindName} for ${d.jobTitle}${when ? ` on ${when}` : ""} was cancelled.`,
          d.manageLink
            ? `You can pick a new time here: ${d.manageLink}`
            : "A member of the team will be in touch.",
        ),
      };
    case "reminder_24h":
    case "reminder_1h":
      return {
        subject: `${kind === "reminder_24h" ? "Tomorrow" : "In about an hour"}: your ${kindName} for ${d.jobTitle}`,
        body: lines(`Hi ${first},`, `A reminder: your ${kindName} is ${when}.`, where, rec, manage),
      };
    case "no_show_followup":
      return {
        subject: `We missed you: ${d.jobTitle}`,
        body: lines(
          `Hi ${first},`,
          `We missed you at your ${kindName}${when ? ` on ${when}` : ""}. These things happen. If you are still interested, pick a new time.`,
          d.manageLink ?? "",
        ),
      };
    case "task":
      return {
        subject: `Your ${kindName} task: ${d.jobTitle}`,
        body: lines(
          `Hi ${first},`,
          `Here is your ${kindName} for ${d.jobTitle}.${d.dueAt ? ` Please send it by ${formatSlot(d.dueAt.getTime(), d.timezone)}.` : ""}`,
          manage,
        ),
      };
  }
}

/** Sends one message about an interview. Returns what happened; never throws for a missing contact. */
export async function sendInterviewMessage(
  db: Db,
  interviewId: string,
  kind: MessageKind,
): Promise<{ sent: boolean; channels: CandidateChannel[]; reason?: string }> {
  const [iv] = await db.select().from(interviews).where(eq(interviews.id, interviewId));
  if (!iv) return { sent: false, channels: [], reason: "gone" };
  if (kind.startsWith("reminder") && iv.status !== "scheduled")
    return { sent: false, channels: [], reason: "not scheduled" };
  const [c] = await db.select().from(candidates).where(eq(candidates.id, iv.candidateId));
  const [job] = await db.select().from(jobs).where(eq(jobs.id, iv.jobId));
  if (!c || c.status === "anonymised" || c.status === "do_not_contact")
    return { sent: false, channels: [], reason: "no contact" };
  const email = decField(c.emailEnc, aadCandidate(c.id, "email"));
  const phone = decField(c.phoneEnc, aadCandidate(c.id, "phone"));
  const token = openToken(iv.scheduleTokenEnc, iv.id);
  const composed = compose(kind, {
    name: c.fullName,
    jobTitle: job?.title ?? "the role",
    type: iv.type as InterviewType,
    startsAt: iv.startsAt,
    timezone: iv.timezone,
    meetingUrl: iv.meetingUrl,
    location: iv.location,
    manageLink: token ? scheduleLink(token) : null,
    recording: iv.recordingEnabled,
    dueAt: iv.dueAt,
  });
  const channels: CandidateChannel[] = [];
  if (email) {
    const r = await sendCandidateMessage({
      workspaceId: c.workspaceId,
      candidateId: c.id,
      channel: "email",
      to: email,
      subject: composed.subject,
      body: composed.body,
      template: `interview_${kind}`,
    });
    if (!r.blocked) channels.push("email");
  }
  if (phone) {
    const [wa] = await db
      .select()
      .from(consents)
      .where(and(eq(consents.candidateId, c.id), eq(consents.purpose, "whatsapp")))
      .orderBy(desc(consents.createdAt))
      .limit(1);
    if (wa?.given) {
      const r = await sendCandidateMessage({
        workspaceId: c.workspaceId,
        candidateId: c.id,
        channel: "whatsapp",
        to: phone,
        body: `${composed.subject}\n\n${composed.body}`,
        template: `interview_${kind}`,
      });
      if (!r.blocked) channels.push("whatsapp");
    }
  }
  return {
    sent: channels.length > 0,
    channels,
    reason: channels.length ? undefined : "no contact",
  };
}

export { RECORDING_CONSENT };

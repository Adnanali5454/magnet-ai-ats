/** Interview jobs: send one message to a candidate, and the five-minute sweep (reminders, outcome nudges, provider cancel retries). */
import { z } from "zod";
import { getDb } from "../../db/client";
import { sendInterviewMessage } from "../../interviews/messages";
import { interviewSweep } from "../../interviews/sweep";
import { defineJob } from "../registry";

export const interviewsMessage = defineJob({
  name: "interviews.message",
  label: "Send an interview message",
  description:
    "Sends one message about an interview to the candidate (invite, confirmation, reminder, change, follow up) through the messaging provider.",
  payload: z.object({
    interviewId: z.string().uuid(),
    kind: z.enum([
      "invite",
      "confirmation",
      "rescheduled",
      "cancelled",
      "reminder_24h",
      "reminder_1h",
      "no_show_followup",
      "task",
    ]),
  }),
  retryLimit: 3,
  retryDelaySeconds: 30,
  expireInSeconds: 120,
  concurrency: 4,
  async handler(p) {
    return sendInterviewMessage(getDb(), p.interviewId, p.kind);
  },
});

export const interviewsSweep = defineJob({
  name: "interviews.sweep",
  label: "Interview reminders and follow ups",
  description:
    "Every 5 minutes: queues reminders 24 hours and 1 hour before each interview, asks recruiters to record what happened after an interview, and retries calendar cancellations that failed.",
  payload: z.object({}),
  schedule: { cron: "*/5 * * * *" },
  retryLimit: 1,
  expireInSeconds: 240,
  async handler() {
    return interviewSweep(getDb());
  },
});

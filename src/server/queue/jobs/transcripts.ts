/** Transcript jobs: the sweep that fetches transcripts after interviews and applies retention, and the AI insights of one interview. */
import { z } from "zod";
import { getDb } from "../../db/client";
import { runInsightsJob } from "../../transcripts/insights";
import { transcriptSweep } from "../../transcripts/fetch";
import { defineJob } from "../registry";

export const transcriptsSweep = defineJob({
  name: "transcripts.sweep",
  label: "Fetch interview transcripts",
  description:
    "Every 5 minutes: asks Google Meet, Microsoft Teams and the LMS for the transcript of each recorded interview that has ended (only where the candidate agreed to recording), retries with a growing delay, and deletes transcripts past their retention date.",
  payload: z.object({}),
  schedule: { cron: "*/5 * * * *" },
  retryLimit: 1,
  expireInSeconds: 240,
  async handler() {
    return transcriptSweep(getDb());
  },
});

export const transcriptsInsights = defineJob({
  name: "transcripts.insights",
  label: "Interview insights",
  description:
    "Writes the AI summary, key moments, evidence per criterion and the AI draft scorecard for one interview from its transcript.",
  payload: z.object({ interviewId: z.string().uuid() }),
  retryLimit: 2,
  retryDelaySeconds: 60,
  expireInSeconds: 600,
  concurrency: 2,
  async handler(p) {
    return runInsightsJob(getDb(), p.interviewId);
  },
});

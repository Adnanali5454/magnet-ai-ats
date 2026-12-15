/** Campus and pre-screen jobs: keep drive numbers fresh during a test, and close pre-screens nobody finished. Both are safe on several workers. */
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../../db/client";
import { campusDrives } from "../../db/schema";
import { syncScores } from "../../campus/results";
import { syncCheckins } from "../../campus/dashboard";
import { expireSessions } from "../../prescreen/service";
import { defineJob } from "../registry";

export const campusSweep = defineJob({
  name: "campus.sweep",
  label: "Refresh campus drives",
  description:
    "Every 5 minutes: copies finished test scores to the students of drives in the test stage and copies QR check-ins from the walk-in queue. Reads only what people already did; it decides nothing.",
  payload: z.object({}),
  schedule: { cron: "*/5 * * * *" },
  singleton: true,
  retryLimit: 1,
  expireInSeconds: 300,
  concurrency: 1,
  async handler() {
    const db = getDb();
    const live = await db.select().from(campusDrives).where(eq(campusDrives.status, "testing"));
    let scored = 0;
    for (const d of live) scored += (await syncScores(db, d.id)).scored;
    const days = await db.select().from(campusDrives);
    let checkedIn = 0;
    for (const d of days)
      if (d.interviewDriveId && d.status !== "closed")
        checkedIn += await syncCheckins(db, d.id, d.interviewDriveId);
    return { drives: live.length, scored, checked_in: checkedIn };
  },
});

export const prescreenExpire = defineJob({
  name: "prescreen.expire",
  label: "Close old pre-screens",
  description:
    "Every 15 minutes: a pre-screen that was not finished before its deadline is closed. Nothing is sent and nobody is rejected.",
  payload: z.object({}),
  schedule: { cron: "*/15 * * * *" },
  singleton: true,
  retryLimit: 1,
  expireInSeconds: 300,
  concurrency: 1,
  async handler() {
    return { expired: await expireSessions(getDb()) };
  },
});

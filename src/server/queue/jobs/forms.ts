/** Magnet Forms jobs: drop-off recovery messages (human approved text only) and clearing old unfinished responses. */
import { z } from "zod";
import { getDb } from "../../db/client";
import { recoverySweep } from "../../forms/recovery";
import { rescanFormFiles } from "../../forms/rescan";
import { purgeStalePartials } from "../../forms/responses";
import { defineJob } from "../registry";

export const formsRecovery = defineJob({
  name: "forms.recovery",
  label: "Form drop-off recovery",
  description:
    "Every 15 minutes: sends one reminder to people who started a form and stopped, only for forms whose message a person approved.",
  payload: z.object({}),
  schedule: { cron: "*/15 * * * *" },
  retryLimit: 1,
  expireInSeconds: 600,
  async handler() {
    return recoverySweep(getDb());
  },
});

export const formsPurgePartials = defineJob({
  name: "forms.purge_partials",
  label: "Clear old unfinished form responses",
  description:
    "Daily: deletes unfinished and spam form responses (and their files) that were last touched more than 90 days ago.",
  payload: z.object({}),
  schedule: { cron: "20 3 * * *" },
  retryLimit: 1,
  expireInSeconds: 900,
  async handler() {
    return purgeStalePartials(getDb(), 90);
  },
});

export const formsRescanFiles = defineJob({
  name: "forms.rescan_files",
  label: "Scan form files again",
  description:
    "Every 10 minutes: scans again the files people added to forms that could not be virus scanned when they arrived. Infected files are deleted.",
  payload: z.object({}),
  schedule: { cron: "*/10 * * * *" },
  retryLimit: 1,
  expireInSeconds: 600,
  async handler() {
    return rescanFormFiles(getDb());
  },
});

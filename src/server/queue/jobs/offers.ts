/** Phase 4 jobs: keep offers in step with HRIS, nudge approvers, chase employers, read background check vendors. */
import { z } from "zod";
import { getDb } from "../../db/client";
import { reconcileOffers, internalWorkspaceId } from "../../offers/webhook";
import { remindApprovers } from "../../offers/reminders";
import { chaseVerifications } from "../../verification/employer";
import { pollBackgroundChecks } from "../../verification/background";
import { rescanDocuments } from "../../verification/documents";
import { defineJob } from "../registry";

export const offersReconcile = defineJob({
  name: "offers.reconcile",
  label: "Check offers with HRIS",
  description:
    "Every minute: re-reads open offers from HRIS so a lost signature message still lands within the minute, and closes offers past their validity date.",
  payload: z.object({}),
  schedule: { cron: "* * * * *" },
  retryLimit: 0,
  expireInSeconds: 120,
  async handler() {
    const db = getDb();
    const ws = await internalWorkspaceId(db);
    return ws ? reconcileOffers(db, ws) : { skipped: true };
  },
});

export const offersApprovalReminders = defineJob({
  name: "offers.approval_reminders",
  label: "Offer approval reminders",
  description: "Reminds approvers in Teams when an offer has waited a day for their decision.",
  payload: z.object({}),
  schedule: { cron: "10 * * * *" },
  retryLimit: 1,
  expireInSeconds: 300,
  async handler() {
    const db = getDb();
    const ws = await internalWorkspaceId(db);
    return ws ? remindApprovers(db, ws) : { skipped: true };
  },
});

export const verificationChase = defineJob({
  name: "verification.chase",
  label: "Chase employer verifications",
  description:
    "Daily: reminds past employers who have not answered (every 3 days, twice) and closes requests after 14 days.",
  payload: z.object({}),
  schedule: { cron: "30 9 * * *" },
  retryLimit: 1,
  expireInSeconds: 600,
  async handler() {
    const db = getDb();
    const ws = await internalWorkspaceId(db);
    return ws ? chaseVerifications(db, ws) : { skipped: true };
  },
});

export const verificationPollBackground = defineJob({
  name: "verification.poll_background",
  label: "Read background check results",
  description:
    "Every 15 minutes: asks the vendor for the state of background checks that are still running.",
  payload: z.object({}),
  schedule: { cron: "*/15 * * * *" },
  retryLimit: 1,
  expireInSeconds: 600,
  async handler() {
    const db = getDb();
    const ws = await internalWorkspaceId(db);
    return ws ? pollBackgroundChecks(db, ws) : { skipped: true };
  },
});

export const verificationRescanDocuments = defineJob({
  name: "verification.rescan_documents",
  label: "Scan candidate documents again",
  description:
    "Every 10 minutes: scans again the uploaded files that could not be virus scanned (scanner off or unreachable). Only a clean file can be accepted.",
  payload: z.object({}),
  schedule: { cron: "*/10 * * * *" },
  retryLimit: 1,
  expireInSeconds: 600,
  async handler() {
    const db = getDb();
    const ws = await internalWorkspaceId(db);
    return ws ? rescanDocuments(db, ws) : { skipped: true };
  },
});

/**
 * The verification gate (plan 7.17): when a job asks for verification, the final offer cannot be sent until the required documents
 * are accepted, employer questions are answered or closed, and any background check is complete and read by a person.
 * The gate reports blockers in plain words. Magnet Admin can override it with a reason (audited).
 */
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  backgroundChecks,
  candidateDocuments,
  jobHiringSettings,
  verificationRequests,
} from "../db/schema";

export interface Gate {
  required: boolean;
  ready: boolean;
  blockers: string[];
}

export async function hiringSettingsFor(db: Db, jobId: string) {
  const [s] = await db.select().from(jobHiringSettings).where(eq(jobHiringSettings.jobId, jobId));
  return s ?? null;
}

export async function verificationGate(
  db: Db,
  applicationId: string,
  jobId: string,
): Promise<Gate> {
  const s = await hiringSettingsFor(db, jobId);
  if (!s?.verificationRequired) return { required: false, ready: true, blockers: [] };
  const blockers: string[] = [];
  const docs = await db
    .select()
    .from(candidateDocuments)
    .where(
      and(
        eq(candidateDocuments.applicationId, applicationId),
        eq(candidateDocuments.stage, "pre_offer"),
      ),
    );
  if (!docs.length) blockers.push("No documents have been requested yet");
  for (const d of docs) {
    if (d.required && d.status !== "accepted")
      blockers.push(`Document not accepted yet: ${d.label} (${d.status})`);
    else if (d.required && d.scanStatus !== "clean")
      blockers.push(`Document not virus scanned yet: ${d.label}`);
  }
  const emp = await db
    .select()
    .from(verificationRequests)
    .where(eq(verificationRequests.applicationId, applicationId));
  for (const v of emp)
    if (v.status === "sent" || v.status === "draft")
      blockers.push(`Waiting for the reply from ${v.employerName}`);
  const bg = await db
    .select()
    .from(backgroundChecks)
    .where(eq(backgroundChecks.applicationId, applicationId));
  const live = bg.filter((b) => b.status !== "cancelled");
  if (s.requireBackgroundCheck && !live.length)
    blockers.push("A background check is required and has not been ordered");
  for (const b of live) {
    if (b.status === "failed") blockers.push("The background check failed to run: order it again");
    else if (b.status !== "complete") blockers.push("The background check is not finished");
    else if (b.result !== "clear" && !b.reviewedBy)
      blockers.push("A person must read the background check result and record a decision");
  }
  return { required: true, ready: blockers.length === 0, blockers };
}

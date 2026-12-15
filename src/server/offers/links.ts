/** One-time decision links for Teams buttons. Only a hash is stored. See decisionLinks in the schema for the rules. */
import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "../db/client";
import { decisionLinks, jobs, offerApprovals, offers } from "../db/schema";
import { appUrl } from "../env";

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");

export interface ApprovalLinks {
  approveUrl: string;
  rejectUrl: string;
  groupId: string;
  expiresAt: Date;
}

export async function createApprovalLinks(
  db: Db,
  workspaceId: string,
  offerId: string,
  approvalId: string,
  hours: number,
  now = new Date(),
): Promise<ApprovalLinks> {
  const groupId = randomBytes(12).toString("hex");
  const expiresAt = new Date(now.getTime() + hours * 3_600_000);
  const urls: Record<string, string> = {};
  for (const action of ["approve", "reject"] as const) {
    const token = newToken();
    await db.insert(decisionLinks).values({
      workspaceId,
      approvalId,
      offerId,
      action,
      groupId,
      tokenHash: hashToken(token),
      expiresAt,
    });
    urls[action] = `${appUrl()}/d/${token}`;
  }
  return { approveUrl: urls.approve, rejectUrl: urls.reject, groupId, expiresAt };
}

export type LinkState = "valid" | "used" | "expired" | "closed" | "not_found";

/** What the confirm page may show without anyone being signed in: no pay, no candidate details. */
export async function describeLink(db: Db, token: string, now = new Date()) {
  if (!token || token.length > 100) return { state: "not_found" as LinkState };
  const [l] = await db
    .select()
    .from(decisionLinks)
    .where(eq(decisionLinks.tokenHash, hashToken(token)));
  if (!l) return { state: "not_found" as LinkState };
  const [row] = await db
    .select({
      code: offers.code,
      designation: offers.designation,
      joiningDate: offers.joiningDate,
      offerStatus: offers.status,
      jobTitle: jobs.title,
      stepLabel: offerApprovals.label,
      approvalStatus: offerApprovals.status,
      stepRole: offerApprovals.approverRole,
    })
    .from(offerApprovals)
    .innerJoin(offers, eq(offers.id, offerApprovals.offerId))
    .innerJoin(jobs, eq(jobs.id, offers.jobId))
    .where(eq(offerApprovals.id, l.approvalId));
  let state: LinkState = "valid";
  if (l.usedAt) state = "used";
  else if (l.expiresAt.getTime() < now.getTime()) state = "expired";
  else if (!row || row.approvalStatus !== "pending" || row.offerStatus !== "pending_approval")
    state = "closed";
  return {
    state,
    action: l.action as "approve" | "reject",
    offer_id: l.offerId,
    approval_id: l.approvalId,
    offer: row
      ? {
          code: row.code,
          role: row.designation,
          job_title: row.jobTitle,
          joining_date: row.joiningDate,
          step: row.stepLabel,
        }
      : null,
    expires_at: l.expiresAt.toISOString(),
  };
}

/** Atomically use the whole group. True for exactly one caller. */
export async function claimGroup(db: Db, groupId: string, userId: string, ip: string | null) {
  const r = await db
    .update(decisionLinks)
    .set({ usedAt: new Date(), usedBy: userId, usedIp: ip })
    .where(and(eq(decisionLinks.groupId, groupId), isNull(decisionLinks.usedAt)))
    .returning({ id: decisionLinks.id });
  return r.length > 0;
}

export async function releaseGroup(db: Db, groupId: string) {
  await db
    .update(decisionLinks)
    .set({ usedAt: null, usedBy: null, usedIp: null })
    .where(eq(decisionLinks.groupId, groupId));
}

/** A decision made in the app also closes any open links for that step. */
export async function closeLinksFor(db: Db, approvalId: string, userId: string | null) {
  await db
    .update(decisionLinks)
    .set({ usedAt: new Date(), usedBy: userId })
    .where(and(eq(decisionLinks.approvalId, approvalId), isNull(decisionLinks.usedAt)));
}

export async function groupOf(db: Db, token: string) {
  const [l] = await db
    .select()
    .from(decisionLinks)
    .where(eq(decisionLinks.tokenHash, hashToken(token)));
  return l ?? null;
}

/**
 * The only place that writes to the HRIS bridge for offers. Every call goes through a ledger (bridge_operations):
 *   - the Idempotency-Key is derived from what the call is about (kind, offer id, a hash of the body), so a retry, a double click or a second
 *     worker sends the same key and HRIS answers from its own ledger;
 *   - a call that finished is never sent again, Magnet answers from the stored response;
 *   - a call that is running in another request makes this one wait with a clear message instead of racing it.
 * HRIS also upserts by natural keys (job + email, Magnet offer id), so even a lost ledger cannot create a second record.
 */
import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { bridgeOperations, type offers } from "../db/schema";
import { AtsError } from "../ats/ctx";
import {
  BridgeError,
  bridge,
  bridgeConfigured,
  type BridgeApplicantsResult,
  type BridgeOffersResult,
  type BridgeOnboardingResult,
} from "../hris/bridge";
import { log } from "../log";
import { decryptComp } from "./comp";

type OfferRow = typeof offers.$inferSelect;
export type OpKind = "applicants" | "offers" | "offers_void" | "onboarding";

const hash8 = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 16);
export const opKey = (kind: OpKind, entityId: string, body: unknown) =>
  `mag:${kind}:${entityId}:${hash8(body)}`;

/** Bridge failures as the API error type, with the friendly sentence. */
export function bridgeToAts(e: unknown): unknown {
  if (e instanceof BridgeError) {
    const status = e.code === "not_configured" ? 503 : e.code === "rejected" ? 422 : 502;
    return new AtsError(
      status,
      `hris_${e.code}`,
      e.detail ? `${e.message} (${e.detail})` : e.message,
    );
  }
  return e;
}

export async function runOp<T>(
  db: Db,
  workspaceId: string,
  offerId: string,
  kind: OpKind,
  entityId: string,
  body: unknown,
  call: (key: string) => Promise<T>,
  /** a key the caller chose (when the body holds values that change on every try, like short-lived links) */
  fixedKey?: string,
): Promise<{ result: T; replayed: boolean }> {
  if (!bridgeConfigured()) throw bridgeToAts(new BridgeError("not_configured"));
  const key = fixedKey ?? opKey(kind, entityId, body);
  await db
    .insert(bridgeOperations)
    .values({ workspaceId, idempotencyKey: key, kind, offerId, status: "pending", attempts: 0 })
    .onConflictDoNothing();
  // claim: not done, and (never tried, failed, or a stuck run older than a minute)
  const claimed = await db
    .update(bridgeOperations)
    .set({ status: "pending", attempts: sql`${bridgeOperations.attempts} + 1`, error: null })
    .where(
      and(
        eq(bridgeOperations.workspaceId, workspaceId),
        eq(bridgeOperations.idempotencyKey, key),
        sql`${bridgeOperations.status} <> 'done'`,
        sql`(${bridgeOperations.attempts} = 0 or ${bridgeOperations.status} = 'failed' or ${bridgeOperations.updatedAt} < now() - interval '60 seconds')`,
      ),
    )
    .returning({ id: bridgeOperations.id });
  if (!claimed.length) {
    const [row] = await db
      .select()
      .from(bridgeOperations)
      .where(
        and(
          eq(bridgeOperations.workspaceId, workspaceId),
          eq(bridgeOperations.idempotencyKey, key),
        ),
      );
    if (row?.status === "done") return { result: row.response as T, replayed: true };
    throw new AtsError(
      409,
      "in_progress",
      "This is already being sent to HRIS. Wait a few seconds and look again.",
    );
  }
  try {
    const result = await call(key);
    await db
      .update(bridgeOperations)
      .set({ status: "done", response: result as object })
      .where(
        and(
          eq(bridgeOperations.workspaceId, workspaceId),
          eq(bridgeOperations.idempotencyKey, key),
        ),
      );
    return { result, replayed: false };
  } catch (e) {
    await db
      .update(bridgeOperations)
      .set({ status: "failed", error: e instanceof Error ? e.message.slice(0, 300) : "failed" })
      .where(
        and(
          eq(bridgeOperations.workspaceId, workspaceId),
          eq(bridgeOperations.idempotencyKey, key),
        ),
      );
    log.warn("bridge call failed", {
      kind,
      offer: offerId,
      code: e instanceof BridgeError ? e.code : "error",
    });
    throw bridgeToAts(e);
  }
}

export interface PeopleBits {
  jobTitle: string;
  jobCode: string;
  jobId: string;
  department: string | null;
  candidate: { id: string; name: string; email: string; phone: string | null };
  applicationId: string;
}

export function applicantsBody(p: PeopleBits, o: OfferRow) {
  return {
    job: {
      magnet_job_id: p.jobId,
      magnet_job_code: p.jobCode,
      title: p.jobTitle,
      department: o.department ?? p.department,
      designation: o.designation,
      location: o.location,
    },
    applicant: {
      magnet_application_id: p.applicationId,
      magnet_candidate_id: p.candidate.id,
      name: p.candidate.name,
      email: p.candidate.email,
      phone: p.candidate.phone,
    },
  };
}

export async function pushApplicant(db: Db, o: OfferRow, p: PeopleBits) {
  const body = applicantsBody(p, o);
  // keyed by application: the same person for the same job is the same HRIS applicant, whatever the offer version
  return runOp<BridgeApplicantsResult>(
    db,
    o.workspaceId,
    o.id,
    "applicants",
    p.applicationId,
    body,
    (k) => bridge.applicants(body, k),
  );
}

export async function pushOffer(db: Db, o: OfferRow, p: PeopleBits, hrisApplicant: string) {
  const comp = decryptComp(o.id, o.compEnc);
  const body = {
    action: "create",
    magnet_offer_id: o.id,
    magnet_offer_code: o.code,
    version: o.version,
    job_applicant: hrisApplicant,
    template: "Offer letter",
    signer: { name: p.candidate.name, email: p.candidate.email },
    offer: {
      designation: o.designation,
      department: o.department,
      grade: o.grade,
      location: o.location,
      employment_type: o.employmentType,
      reports_to: o.reportsTo,
      joining_date: o.joiningDate,
      probation_months: o.probationMonths,
      notice_period_days: o.noticePeriodDays,
      valid_until: o.validUntil?.toISOString() ?? null,
      currency: comp?.currency,
      annual_ctc: comp?.annual_ctc,
      components: comp?.components,
      joining_bonus: comp?.joining_bonus ?? null,
    },
    letter_sha256: o.letterHash,
  };
  return runOp<BridgeOffersResult>(
    db,
    o.workspaceId,
    o.id,
    "offers",
    `${o.id}:v${o.version}`,
    body,
    (k) => bridge.offers(body, k),
  );
}

export async function pushVoid(db: Db, o: OfferRow, reason: string) {
  const body = { action: "void", magnet_offer_id: o.id, reason: reason.slice(0, 200) };
  return runOp<BridgeOffersResult>(
    db,
    o.workspaceId,
    o.id,
    "offers_void",
    `${o.id}:v${o.version}`,
    body,
    (k) => bridge.offers(body, k),
  );
}

export async function pushOnboarding(
  db: Db,
  o: OfferRow,
  mode: "form_request" | "direct_employee",
  documents: unknown[],
) {
  const body = {
    magnet_offer_id: o.id,
    job_applicant: o.hrisApplicant,
    job_offer: o.hrisOffer,
    mode,
    joining_date: o.joiningDate,
    documents,
  };
  // documents carry short-lived links, so the body would change on every try: key on the offer and the mode only
  const key = opKey("onboarding", o.id, { magnet_offer_id: o.id, mode });
  return runOp<BridgeOnboardingResult>(
    db,
    o.workspaceId,
    o.id,
    "onboarding",
    o.id,
    body,
    (k) => bridge.onboarding(body, k),
    key,
  );
}

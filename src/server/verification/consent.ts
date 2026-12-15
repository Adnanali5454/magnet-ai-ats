/** Consent for verification (employer contact, background check, DigiLocker). Stored in the same consents table as the careers site. */
import { and, desc, eq, isNull } from "drizzle-orm";
import type { Db } from "../db/client";
import { consents } from "../db/schema";

export const VERIFICATION_PURPOSES = ["verification", "background_check", "digilocker"] as const;
export type VerificationPurpose = (typeof VERIFICATION_PURPOSES)[number];

export const CONSENT_TEXT: Record<VerificationPurpose, { version: string; text: string }> = {
  verification: {
    version: "verification-v1",
    text: "I agree that our company may contact my past employers to confirm my job title, dates and reason for leaving.",
  },
  background_check: {
    version: "background-v1",
    text: "I agree that our company may ask a background check company to confirm my identity, address, education and work history.",
  },
  digilocker: {
    version: "digilocker-v1",
    text: "I agree to fetch my issued documents from DigiLocker for this job application.",
  },
};

export async function hasConsent(db: Db, candidateId: string, purpose: VerificationPurpose) {
  const [c] = await db
    .select()
    .from(consents)
    .where(
      and(
        eq(consents.candidateId, candidateId),
        eq(consents.purpose, purpose),
        eq(consents.given, true),
        isNull(consents.withdrawnAt),
      ),
    )
    .orderBy(desc(consents.createdAt))
    .limit(1);
  return c ?? null;
}

export async function recordConsent(
  db: Db,
  workspaceId: string,
  candidateId: string,
  purpose: VerificationPurpose,
  channel: "portal" | "staff" | "email",
) {
  const existing = await hasConsent(db, candidateId, purpose);
  if (existing) return existing;
  const [c] = await db
    .insert(consents)
    .values({
      workspaceId,
      candidateId,
      purpose,
      channel,
      given: true,
      givenAt: new Date(),
      textVersion: CONSENT_TEXT[purpose].version,
      source: channel === "portal" ? "candidate" : "staff",
    })
    .returning();
  return c;
}

export async function withdrawConsent(db: Db, candidateId: string, purpose: VerificationPurpose) {
  await db
    .update(consents)
    .set({ given: false, withdrawnAt: new Date() })
    .where(
      and(
        eq(consents.candidateId, candidateId),
        eq(consents.purpose, purpose),
        isNull(consents.withdrawnAt),
      ),
    );
}

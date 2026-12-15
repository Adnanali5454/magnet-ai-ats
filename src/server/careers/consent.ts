/** Keeps the exact consent wording in the database, one row per purpose and version, so a stored consent can always be traced to its text. */
import type { Db } from "../db/client";
import { consentTexts } from "../db/schema";
import { CONSENT_PURPOSES } from "@/lib/careers";

export async function ensureConsentTexts(db: Db, workspaceId: string) {
  await db
    .insert(consentTexts)
    .values(
      CONSENT_PURPOSES.map((c) => ({
        workspaceId,
        purpose: c.purpose,
        version: c.version,
        body: c.body,
      })),
    )
    .onConflictDoNothing();
}

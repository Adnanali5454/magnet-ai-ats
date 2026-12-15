import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { LocalDiskStorage, setStorage } from "../../src/server/intake/storage";
import { FakeVirusScanner, setVirusScanner } from "../../src/server/intake/virus";
import { candidateDocuments } from "../../src/server/db/schema";
import { requestDocuments } from "../../src/server/verification/documents";
import type { TestDb } from "../helpers/setup-test-db";

export {
  applicantInOfferStage,
  makeActors,
  moreApplicants,
  standIn,
  NEW_OFFER,
  approvedOffer,
  signedOffer,
  enableTeams,
} from "../offers/_kit";

export function useTempStorage() {
  setStorage(new LocalDiskStorage(mkdtempSync(join(tmpdir(), "magnet-p4-"))));
  // the gate only accepts files a scanner called clean; tests that need "no scanner" call setVirusScanner(undefined) themselves
  setVirusScanner(new FakeVirusScanner());
}

export const PDF = (extra = "") => Buffer.from(`%PDF-1.4\n1 0 obj<<>>endobj\n${extra}\n%%EOF`);
// 1x1 transparent PNG
export const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
export const EICAR = Buffer.from(
  "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*",
);
export const EXE = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(200, 1)]);

/** Request the whole default checklist for an application and return the rows by item key. */
export async function docsFor(t: TestDb, app: { id: string; candidateId: string; jobId: string }) {
  await requestDocuments(t.db, t.workspaceId, app, "all");
  const rows = await t.db
    .select()
    .from(candidateDocuments)
    .where(eq(candidateDocuments.applicationId, app.id));
  return Object.fromEntries(rows.map((r) => [r.itemKey, r])) as Record<
    string,
    (typeof rows)[number]
  >;
}

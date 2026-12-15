/**
 * Timer: form files whose virus scan was "skipped" (no scanner configured at upload) are scanned again, like candidate documents. A clean
 * answer marks the file clean; an infected one deletes the bytes, marks the file infected and removes any candidate file made from it.
 */
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client";
import { candidateFiles, formFiles } from "../db/schema";
import { getVirusScanner } from "../intake/virus";
import { getStorage } from "../intake/storage";
import { writeAudit } from "../services/audit";

export async function rescanFormFiles(db: Db, limit = 50) {
  const rows = await db
    .select()
    .from(formFiles)
    .where(inArray(formFiles.scan, ["skipped", "error"]))
    .limit(limit);
  const out = { checked: 0, clean: 0, infected: 0, still_unscanned: 0 };
  for (const x of rows) {
    out.checked++;
    try {
      const bytes = await getStorage().get(x.storageKey);
      const verdict = await getVirusScanner().scan(bytes, x.name);
      if (verdict.status === "clean") {
        await db.update(formFiles).set({ scan: "clean" }).where(eq(formFiles.id, x.id));
        out.clean++;
      } else if (verdict.status === "infected") {
        if (x.candidateFileId)
          await db.delete(candidateFiles).where(eq(candidateFiles.id, x.candidateFileId));
        await db
          .update(formFiles)
          .set({ scan: "infected", candidateFileId: null })
          .where(and(eq(formFiles.id, x.id)));
        await getStorage()
          .delete(x.storageKey)
          .catch(() => undefined);
        await writeAudit(db, {
          workspaceId: x.workspaceId,
          actorLabel: "timer",
          action: "forms.file_rescanned",
          entityType: "form",
          entityId: x.formId,
          after: { response_id: x.responseId, scan: "infected" },
        });
        out.infected++;
      } else out.still_unscanned++;
    } catch {
      out.still_unscanned++;
    }
  }
  return out;
}

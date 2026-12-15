/** Test kit for intake: temp storage, a fake virus scanner, a queue that collects item ids, and a drain that runs the pipeline with N workers. */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, inArray } from "drizzle-orm";
import type { Db } from "../../src/server/db/client";
import { intakeItems } from "../../src/server/db/schema";
import { notifyIfComplete } from "../../src/server/intake/batches";
import { processItem, type PipelineDeps } from "../../src/server/intake/pipeline";
import { LocalDiskStorage, setStorage } from "../../src/server/intake/storage";
import { FakeVirusScanner, setVirusScanner } from "../../src/server/intake/virus";
import { setJobQueue } from "../../src/server/queue/service";
import type { JobQueue } from "../../src/server/queue/types";

export const queued: string[] = [];
class CollectingQueue implements JobQueue {
  async enqueue(name: string, payload?: unknown) {
    if (name === "intake.process_item") queued.push((payload as { itemId: string }).itemId);
    return "job";
  }
  async schedule() {}
}

export function setupIntake() {
  process.env.MAGNET_INTAKE_INLINE = "off";
  const dir = mkdtempSync(join(tmpdir(), "magnet-intake-"));
  setStorage(new LocalDiskStorage(dir));
  const scanner = new FakeVirusScanner();
  setVirusScanner(scanner);
  setJobQueue(new CollectingQueue());
  queued.length = 0;
  return { dir, scanner };
}

/** Run every queued item with `concurrency` workers, like the worker would. Returns the item ids processed. */
export async function drain(db: Db, concurrency = 4, deps: PipelineDeps = {}): Promise<string[]> {
  const done: string[] = [];
  const next = async () => {
    for (;;) {
      const id = queued.shift();
      if (!id) return;
      try {
        await processItem(db, id, deps);
        await notifyIfComplete(db, id);
      } catch {
        /* a retryable failure leaves the item queued; tests that care look at its status */
      }
      done.push(id);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, next));
  return done;
}

export async function itemsByStatus(db: Db, ids: string[]) {
  const rows = ids.length
    ? await db.select().from(intakeItems).where(inArray(intakeItems.id, ids))
    : [];
  const by: Record<string, number> = {};
  for (const r of rows) by[r.status] = (by[r.status] ?? 0) + 1;
  return { rows, by };
}
export const itemOf = async (db: Db, id: string) =>
  (await db.select().from(intakeItems).where(eq(intakeItems.id, id)))[0];

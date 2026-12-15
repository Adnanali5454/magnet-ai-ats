/** Per job database lock (table job_locks). Expires on its own, so a crashed worker never blocks a job for long. */
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { jobLocks } from "../db/schema";
import { uuidv7 } from "../db/id";

export async function acquireJobLock(
  db: Db,
  name: string,
  holder: string,
  ttlSeconds: number,
): Promise<boolean> {
  const rows = await db.execute(sql`
    insert into job_locks (id, name, locked_by, locked_until)
    values (${uuidv7()}, ${name}, ${holder}, now() + make_interval(secs => ${ttlSeconds}))
    on conflict (name) do update
      set locked_by = excluded.locked_by, locked_until = excluded.locked_until, updated_at = now()
      where job_locks.locked_until < now()
    returning name`);
  return rows.length > 0;
}

export async function releaseJobLock(db: Db, name: string, holder: string): Promise<void> {
  await db.delete(jobLocks).where(and(eq(jobLocks.name, name), eq(jobLocks.lockedBy, holder)));
}

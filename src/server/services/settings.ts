import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { settings } from "../db/schema";
import { decryptText, encryptText } from "../security/crypto";

const aad = (workspaceId: string, key: string) => `settings:${workspaceId}:${key}`;

export async function setSetting(
  db: Db,
  workspaceId: string,
  key: string,
  value: string,
  opts: { secret?: boolean; userId?: string } = {},
) {
  const stored = opts.secret ? encryptText(value, aad(workspaceId, key)) : value;
  await db
    .insert(settings)
    .values({ workspaceId, key, value: stored, isSecret: !!opts.secret, updatedBy: opts.userId })
    .onConflictDoUpdate({
      target: [settings.workspaceId, settings.key],
      set: { value: stored, isSecret: !!opts.secret, updatedBy: opts.userId ?? null },
    });
}

export async function getSetting(db: Db, workspaceId: string, key: string): Promise<string | null> {
  const [row] = await db
    .select()
    .from(settings)
    .where(and(eq(settings.workspaceId, workspaceId), eq(settings.key, key)));
  if (!row) return null;
  return row.isSecret ? decryptText(row.value, aad(workspaceId, key)) : row.value;
}

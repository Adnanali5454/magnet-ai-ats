/** Monthly AI budget: spend so far, alerts at 80% and 100% (once per month each), and the hard stop. */
import { and, eq, gte, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { aiCalls } from "../db/schema";
import { getSetting, setSetting } from "../services/settings";
import { logLine } from "../queue/runner";

export interface BudgetAlert {
  level: 80 | 100;
  spentUsd: number;
  capUsd: number;
  month: string;
}
export type BudgetAlertHook = (a: BudgetAlert) => void | Promise<void>;

let hook: BudgetAlertHook = (a) => logLine("warn", `AI budget at ${a.level}%`, { ...a });
export function setBudgetAlertHook(fn: BudgetAlertHook) {
  hook = fn;
}

/** First instant of the current month in India time, as a Date. */
export function monthStart(now: Date = new Date()): Date {
  const ist = new Date(now.getTime() + 5.5 * 3_600_000);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - 5.5 * 3_600_000);
}
export const monthKey = (now: Date = new Date()) => {
  const ist = new Date(now.getTime() + 5.5 * 3_600_000);
  return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, "0")}`;
};

export async function spentThisMonth(
  db: Db,
  workspaceId: string,
  now: Date = new Date(),
): Promise<number> {
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${aiCalls.costUsd}), 0)` })
    .from(aiCalls)
    .where(and(eq(aiCalls.workspaceId, workspaceId), gte(aiCalls.createdAt, monthStart(now))));
  return Number(row?.total ?? 0);
}

/** Raise the 80% / 100% alerts once per month. Call after a paid call was logged. */
export async function checkBudgetAlerts(
  db: Db,
  workspaceId: string,
  capUsd: number,
  now: Date = new Date(),
) {
  if (capUsd <= 0) return;
  const spent = await spentThisMonth(db, workspaceId, now);
  const pct = (spent / capUsd) * 100;
  const level = pct >= 100 ? 100 : pct >= 80 ? 80 : 0;
  if (!level) return;
  const key = `ai.budget_alert.${monthKey(now)}`;
  const done = Number((await getSetting(db, workspaceId, key)) ?? 0);
  if (done >= level) return;
  await setSetting(db, workspaceId, key, String(level));
  try {
    await hook({ level: level as 80 | 100, spentUsd: spent, capUsd, month: monthKey(now) });
  } catch (e) {
    logLine("error", "AI budget alert hook failed", {
      error: e instanceof Error ? e.message : String(e),
    });
  }
}

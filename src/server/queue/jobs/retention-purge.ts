import { z } from "zod";
import { defineJob } from "../registry";

/** Inactive candidate data is kept 5 years, then anonymised after a warning message (owner decision, plan 11). */
export const RETENTION_YEARS = 5;
/** Days before anonymisation that the candidate is warned (assumption: 30 days, to be confirmed with HR). */
export const RETENTION_WARNING_DAYS = 30;

export interface RetentionCandidate {
  id: string;
  lastActivityAt: Date;
}
export interface RetentionPlan {
  cutoff: Date;
  warnBefore: Date;
}
export function retentionPlan(now: Date = new Date()): RetentionPlan {
  const cutoff = new Date(now);
  cutoff.setFullYear(cutoff.getFullYear() - RETENTION_YEARS);
  const warnBefore = new Date(cutoff.getTime() + RETENTION_WARNING_DAYS * 86_400_000);
  return { cutoff, warnBefore };
}

/** Phase 1 replaces this with a query on the candidates table. Until then there is nothing to purge. */
export const retentionFinder: {
  toWarn: (plan: RetentionPlan) => Promise<RetentionCandidate[]>;
  toAnonymise: (plan: RetentionPlan) => Promise<RetentionCandidate[]>;
} = {
  toWarn: async () => [],
  toAnonymise: async () => [],
};

export const retentionPurge = defineJob({
  name: "retention.purge",
  label: "Retention purge",
  description:
    "Warns, then anonymises, candidates inactive for 5 years. Does nothing until candidates exist.",
  payload: z.object({}),
  schedule: { cron: "30 2 * * *" },
  retryLimit: 2,
  async handler(_p, ctx) {
    const plan = retentionPlan();
    const warn = await retentionFinder.toWarn(plan);
    const purge = await retentionFinder.toAnonymise(plan);
    ctx.log("retention check", { toWarn: warn.length, toAnonymise: purge.length });
  },
});

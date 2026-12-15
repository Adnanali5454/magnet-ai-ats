/* eslint-disable @typescript-eslint/no-explicit-any */
/** Referral portal resources. Any signed-in employee with a Magnet role can refer; HR and recruiters see all and set the bonus state. Docs: docs/PORTAL.md. */
import { z } from "zod";
import {
  BonusInput,
  RulesInput,
  allReferrals,
  getRules,
  myReferrals,
  openJobsForReferral,
  ReferralInput,
  saveRules,
  setBonus,
  submitReferral,
} from "../referrals/service";
import { need } from "../ats/ctx";
import { created, dry, isSession, routeIn } from "./p4-kit";

const r = routeIn("Referrals");

r({
  method: "GET",
  path: "/referrals/jobs",
  operationId: "referralJobs",
  summary: "Open jobs an employee may refer people to",
  scope: "read",
  handler: (a) => openJobsForReferral(a),
});
r({
  method: "GET",
  path: "/referrals/mine",
  operationId: "myReferrals",
  summary: "Your own referrals with a plain status and bonus state, plus the bonus rules",
  scope: "read",
  handler: (a) => myReferrals(a),
});
r({
  method: "GET",
  path: "/referrals/rules",
  operationId: "referralRules",
  summary: "Referral bonus rules shown to employees",
  scope: "read",
  handler: async (a) => {
    need(a, "referrals.submit");
    return getRules(a.db, a.workspaceId);
  },
});
r({
  method: "PUT",
  path: "/referrals/rules",
  operationId: "saveReferralRules",
  summary: "Change the referral bonus rules. Magnet Admin only",
  scope: "write",
  body: RulesInput.and(dry),
  handler: (a, c) => {
    const { dry_run, ...i } = c.body;
    return saveRules(a, i, { dryRun: dry_run });
  },
});
r({
  method: "GET",
  path: "/referrals",
  operationId: "listReferrals",
  summary: "Every referral (HR and recruiters). Names follow blind mode",
  scope: "read",
  query: z.object({
    status: z.string().max(20).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
  }),
  handler: (a, c) => allReferrals(a, c.query),
});
r({
  method: "POST",
  path: "/referrals",
  operationId: "createReferral",
  summary:
    "Refer someone to an open job. The referrer confirms the person agreed to be contacted. The answer is the same whether or not the person is already known",
  scope: "write",
  body: ReferralInput.partial({ consent: true }).extend({ consent: z.boolean() }).and(dry),
  handler: async (a, c) => {
    const { dry_run, ...i } = c.body;
    const out = await submitReferral(a, i as any, { dryRun: dry_run });
    return dry_run ? out : created(out);
  },
});
r({
  method: "POST",
  path: "/referrals/{id}/bonus",
  operationId: "setReferralBonus",
  summary: "HR marks the bonus pending, eligible, paid or not eligible",
  scope: "write",
  body: BonusInput.and(dry),
  handler: (a, c) => {
    const { dry_run, ...i } = c.body;
    return setBonus(a, c.params.id, i, { dryRun: dry_run, human: isSession(c) });
  },
});

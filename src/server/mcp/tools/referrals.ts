/* eslint-disable @typescript-eslint/no-explicit-any */
/** Phase 4 MCP tools: referral portal. Docs: docs/mcp-tools/referrals.md. */
import { z } from "zod";
import {
  BonusInput,
  allReferrals,
  getRules,
  myReferrals,
  openJobsForReferral,
  setBonus,
  submitReferral,
} from "../../referrals/service";
import { need } from "../../ats/ctx";
import { mcpGroup, uuid } from "./p4-kit";

const { read, write } = mcpGroup("referrals");

read({
  name: "referrals_jobs",
  title: "Jobs open for referral",
  description: "Open jobs an employee may refer people to.",
  run: (a) => openJobsForReferral(a),
});
read({
  name: "referrals_mine",
  title: "My referrals",
  description: "Your own referrals with a plain status, the bonus state and the bonus rules.",
  run: (a) => myReferrals(a),
});
read({
  name: "referrals_rules",
  title: "Referral bonus rules",
  description: "The bonus rules shown to employees.",
  run: async (a) => {
    need(a, "referrals.submit");
    return getRules(a.db, a.workspaceId);
  },
});
read({
  name: "referrals_list",
  title: "All referrals",
  description: "Every referral (Magnet Admin and Recruiter). Names follow blind mode.",
  shape: { status: z.string().max(20).optional() },
  run: (a, x) => allReferrals(a, x),
});
write({
  name: "referral_create",
  title: "Refer someone",
  description:
    "Refers a person to an open job as the person behind the key. `consent` must be true: you confirm they agreed to be contacted. The answer is the same whether or not they are already known.",
  shape: {
    job_id: uuid,
    name: z.string().min(2).max(120),
    email: z.string().email().max(200),
    phone: z.string().max(30).optional(),
    relationship: z.string().max(80).optional(),
    note: z.string().max(1000).optional(),
    consent: z.boolean(),
  },
  run: (a, x, dryRun) => submitReferral(a, x as any, { dryRun }),
});
write({
  name: "referral_bonus_set",
  title: "Set a referral bonus state",
  description:
    "Marks the bonus of a referral pending, eligible or not_eligible (Magnet Admin and Recruiter). `paid` and your own referrals are refused: a person records payment in the web app.",
  shape: {
    referral_id: uuid,
    bonus_status: BonusInput.shape.bonus_status,
    note: z.string().max(300).optional(),
  },
  run: (a, x, dryRun) =>
    setBonus(a, x.referral_id, { bonus_status: x.bonus_status, note: x.note }, { dryRun }),
});

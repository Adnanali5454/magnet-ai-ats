import type { Db } from "../db/client";
import type { SessionUser } from "../api/http";
import { actorFromAuth } from "../ats/actor";
import { homeNumbers, type HomeNumbers } from "../ats/crm";
import { sql } from "drizzle-orm";
import { offersWaiting } from "../offers/waiting";

/** Whole-workspace totals that tell the Home journey cards how far along each role is (existence, not private detail). */
export interface HomeProgress {
  requisitionsTotal: number;
  jobsTotal: number;
  jobsPublished: number;
  applicationsTotal: number;
  applicationsScored: number;
  interviewsTotal: number;
  scorecardsTotal: number;
  offersTotal: number;
  connectorsOn: number;
  teamSize: number;
  formsTotal: number;
}
export type HomeCounts = HomeNumbers & { offersWaiting: number; progress: HomeProgress };

/**
 * The numbers on the Home page ("what needs me today"). Every count is a real query scoped to what the person may see
 * (src/server/ats/crm.ts homeNumbers). Offers waiting = steps you can approve plus approved offers you can send.
 */
export async function getHomeCounts(db: Db, user: SessionUser): Promise<HomeCounts> {
  const actor = actorFromAuth(
    db,
    {
      keyId: "session",
      keyName: "web",
      workspaceId: user.workspaceId,
      scopes: ["read"],
      rateLimitPerMin: 600,
      user,
    },
    "web",
  );
  return {
    ...(await homeNumbers(actor)),
    offersWaiting: await offersWaiting(actor),
    progress: await homeProgress(db, user.workspaceId),
  };
}

async function homeProgress(db: Db, ws: string): Promise<HomeProgress> {
  const rows = await db.execute<Record<keyof HomeProgress, number>>(sql`select
    (select count(*)::int from requisitions where workspace_id = ${ws}) as "requisitionsTotal",
    (select count(*)::int from jobs where workspace_id = ${ws} and not is_template) as "jobsTotal",
    (select count(*)::int from jobs where workspace_id = ${ws} and not is_template and status = 'open' and careers_visible) as "jobsPublished",
    (select count(*)::int from applications where workspace_id = ${ws}) as "applicationsTotal",
    (select count(distinct application_id)::int from application_scores where workspace_id = ${ws}) as "applicationsScored",
    (select count(*)::int from interviews where workspace_id = ${ws}) as "interviewsTotal",
    (select count(*)::int from scorecards where workspace_id = ${ws}) as "scorecardsTotal",
    (select count(*)::int from offers where workspace_id = ${ws}) as "offersTotal",
    (select count(*)::int from connectors where workspace_id = ${ws} and enabled) as "connectorsOn",
    (select count(distinct user_id)::int from user_roles where workspace_id = ${ws}) as "teamSize",
    (select count(*)::int from forms where workspace_id = ${ws}) as "formsTotal"`);
  return [...rows][0] as HomeProgress;
}

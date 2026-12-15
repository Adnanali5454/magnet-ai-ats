/**
 * Data scope (plan 7.14). Role capabilities say what a person may do; these functions say which rows they may see.
 *   Admin, Recruiter, Coordinator, Viewer: every job and candidate in the workspace.
 *   Hiring Manager: jobs they manage, created, or sit on the team of (and those applications).
 *   Interviewer: only applications assigned to them (and the jobs those belong to).
 *   Agency: jobs shared with them (job_team role agency) and candidates they submitted.
 * Viewer is read only: the write checks use capabilities, which Viewer lacks.
 */
import { sql, type SQL } from "drizzle-orm";
import { has, type Actor } from "./ctx";
import { can } from "@/lib/roles";

export const isBroad = (a: Actor) => has(a, "magnet_admin", "recruiter", "coordinator", "viewer");
/** Sees internal information (source, scores, rejections, other people's notes). Interviewers and Agency do not. */
export const isInternal = (a: Actor) =>
  has(a, "magnet_admin", "recruiter", "coordinator", "hiring_manager", "viewer");
export const canContact = (a: Actor) => can(a.roles, "sensitive.contact");
export const canComp = (a: Actor) => can(a.roles, "sensitive.compensation");

const uid = (a: Actor) => a.userId ?? "00000000-0000-0000-0000-000000000000";

/** SQL condition for rows of `jobs` (alias `j`) the actor can see; undefined means all. */
export function jobScope(a: Actor, alias = "j"): SQL | undefined {
  if (isBroad(a)) return undefined;
  const j = sql.raw(alias);
  const parts: SQL[] = [];
  if (has(a, "hiring_manager"))
    parts.push(
      sql`(${j}.hiring_manager_id = ${uid(a)} or ${j}.created_by = ${uid(a)} or ${j}.recruiter_id = ${uid(a)}
        or exists (select 1 from job_team jt where jt.job_id = ${j}.id and jt.user_id = ${uid(a)}))`,
    );
  if (has(a, "interviewer"))
    parts.push(
      sql`(exists (select 1 from job_team jt where jt.job_id = ${j}.id and jt.user_id = ${uid(a)} and jt.role = 'panel')
        or exists (select 1 from applications ap join application_assignments aa on aa.application_id = ap.id
                   where ap.job_id = ${j}.id and aa.user_id = ${uid(a)}))`,
    );
  if (has(a, "agency"))
    parts.push(
      sql`exists (select 1 from job_team jt where jt.job_id = ${j}.id and jt.user_id = ${uid(a)} and jt.role = 'agency')`,
    );
  return parts.length ? sql`(${sql.join(parts, sql` or `)})` : sql`false`;
}

/** SQL condition for rows of `applications` (alias `ap`) the actor can see; undefined means all. */
export function applicationScope(a: Actor, alias = "ap"): SQL | undefined {
  if (isBroad(a)) return undefined;
  const ap = sql.raw(alias);
  const parts: SQL[] = [];
  if (has(a, "hiring_manager"))
    parts.push(
      sql`exists (select 1 from jobs j where j.id = ${ap}.job_id and ${jobScope(a, "j")})`,
    );
  if (has(a, "interviewer"))
    parts.push(
      sql`exists (select 1 from application_assignments aa where aa.application_id = ${ap}.id and aa.user_id = ${uid(a)})`,
    );
  if (has(a, "agency"))
    parts.push(
      sql`(${ap}.submitted_by = ${uid(a)} and exists (select 1 from job_team jt where jt.job_id = ${ap}.job_id and jt.user_id = ${uid(a)} and jt.role = 'agency'))`,
    );
  return parts.length ? sql`(${sql.join(parts, sql` or `)})` : sql`false`;
}

/** SQL condition for rows of `candidates` (alias `c`) the actor can see; undefined means all. */
export function candidateScope(a: Actor, alias = "c"): SQL | undefined {
  if (isBroad(a)) return undefined;
  const c = sql.raw(alias);
  const own = has(a, "agency") ? sql`${c}.submitted_by = ${uid(a)} or ` : sql``;
  return sql`(${own}exists (select 1 from applications ap where ap.candidate_id = ${c}.id and ${applicationScope(a, "ap")}))`;
}

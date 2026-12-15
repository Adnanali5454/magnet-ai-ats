/**
 * Who sees which interview (plan 7.14).
 *   Admin, Recruiter, Coordinator, Viewer: every interview.
 *   Hiring Manager: interviews of their jobs.
 *   Interviewer: only interviews they sit on.   Agency: none.
 * Scorecards are blind until submit: a person who sits on an interview sees other people's scorecards only after submitting their own.
 */
import { and, eq, sql, type SQL } from "drizzle-orm";
import { E, has, uuidOr404, type Actor } from "../ats/ctx";
import { isBroad, jobScope } from "../ats/access";
import { interviews } from "../db/schema";

export function interviewScope(a: Actor, alias = "iv"): SQL | undefined {
  if (isBroad(a)) return undefined;
  const iv = sql.raw(alias);
  const uid = a.userId ?? "00000000-0000-0000-0000-000000000000";
  const parts: SQL[] = [];
  if (has(a, "hiring_manager"))
    parts.push(
      sql`exists (select 1 from jobs j where j.id = ${iv}.job_id and ${jobScope(a, "j")})`,
    );
  if (has(a, "interviewer"))
    parts.push(
      sql`exists (select 1 from interview_participants ip where ip.interview_id = ${iv}.id and ip.user_id = ${uid})`,
    );
  return parts.length ? sql`(${sql.join(parts, sql` or `)})` : sql`false`;
}

export async function loadInterview(actor: Actor, id: string) {
  const [iv] = await actor.db
    .select()
    .from(interviews)
    .where(
      and(
        eq(interviews.id, uuidOr404(id, "interview")),
        eq(interviews.workspaceId, actor.workspaceId),
        interviewScope(actor, "interviews"),
      ),
    );
  if (!iv) throw E.notFound("No such interview");
  return iv;
}

/** Interviewers and Agency never see contact details; everyone else follows the sensitive.contact capability. */
export const seesContact = (a: Actor) =>
  !has(a, "interviewer", "agency") ||
  has(a, "magnet_admin", "recruiter", "coordinator", "hiring_manager");

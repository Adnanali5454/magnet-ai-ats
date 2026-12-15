/** Interviewer analytics: how fast feedback arrives, how a person scores against the rest of the panel, how often they agree with it. */
import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { audit, has, need, type Actor } from "../ats/ctx";
import {
  aiInterviewInsights,
  interviewParticipants,
  interviews,
  scorecards,
  users,
} from "../db/schema";
import { RECOMMENDATION_SCORE, type Recommendation } from "@/lib/interviews";

const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const median = (a: number[]) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const sd = (a: number[]) => {
  const m = mean(a);
  return m === null || a.length < 2
    ? null
    : Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length);
};
const round = (n: number | null, d = 2) => (n === null ? null : Math.round(n * 10 ** d) / 10 ** d);

export async function interviewerAnalytics(actor: Actor, f: { from?: string; to?: string } = {}) {
  need(actor, "scorecards.submit");
  const all = has(actor, "magnet_admin", "recruiter", "hiring_manager");
  const from = f.from ? new Date(f.from) : new Date(Date.now() - 90 * 86_400_000);
  const to = f.to ? new Date(f.to) : new Date();
  const ivs = await actor.db
    .select()
    .from(interviews)
    .where(
      and(
        eq(interviews.workspaceId, actor.workspaceId),
        gte(interviews.endsAt, from),
        lte(interviews.endsAt, to),
        inArray(interviews.status, ["scheduled", "completed"]),
      ),
    );
  if (!ivs.length) return { from: from.toISOString(), to: to.toISOString(), interviewers: [] };
  const ids = ivs.map((i) => i.id);
  const parts = await actor.db
    .select({ p: interviewParticipants, name: users.name })
    .from(interviewParticipants)
    .innerJoin(users, eq(users.id, interviewParticipants.userId))
    .where(
      and(inArray(interviewParticipants.interviewId, ids), eq(interviewParticipants.scores, true)),
    );
  const cards = await actor.db
    .select()
    .from(scorecards)
    .where(and(inArray(scorecards.interviewId, ids), eq(scorecards.status, "submitted")));
  // from the AI notes of recorded interviews (computed in code from the transcript): how much of the question guide was covered, and how much the interviewer talked
  const notes = await actor.db
    .select()
    .from(aiInterviewInsights)
    .where(
      and(
        inArray(aiInterviewInsights.interviewId, ids),
        inArray(aiInterviewInsights.kind, ["coverage", "talk_time"]),
      ),
    );
  const coverageOf = new Map<string, number>();
  const talkOf = new Map<string, number>();
  for (const n of notes) {
    const c = n.content as { percent?: number; interviewer_ms?: number; candidate_ms?: number };
    if (n.kind === "coverage" && typeof c.percent === "number")
      coverageOf.set(n.interviewId, c.percent);
    if (n.kind === "talk_time" && (c.interviewer_ms ?? 0) + (c.candidate_ms ?? 0) > 0)
      talkOf.set(
        n.interviewId,
        Math.round(
          ((c.interviewer_ms ?? 0) / ((c.interviewer_ms ?? 0) + (c.candidate_ms ?? 0))) * 100,
        ),
      );
  }
  const sat = new Map<string, string[]>();
  for (const { p } of parts) sat.set(p.userId, [...(sat.get(p.userId) ?? []), p.interviewId]);
  const endOf = new Map(ivs.map((i) => [i.id, i.endsAt!.getTime()]));
  const avgScore = (c: (typeof cards)[number]) =>
    mean((c.ratings as { score: number }[]).map((r) => r.score)) ?? 0;
  // group by application and stage for the "versus the panel" numbers
  const groups = new Map<string, typeof cards>();
  for (const c of cards) {
    const k = `${c.applicationId}:${c.stageId ?? ""}`;
    groups.set(k, [...(groups.get(k) ?? []), c]);
  }
  const people = new Map<string, { name: string; planned: number }>();
  for (const { p, name } of parts) {
    const e = people.get(p.userId) ?? { name, planned: 0 };
    e.planned++;
    people.set(p.userId, e);
  }
  const out = [];
  for (const [uid, info] of people) {
    if (!all && uid !== actor.userId) continue;
    const mine = cards.filter((c) => c.userId === uid);
    const hours = mine.map((c) =>
      Math.max(0, (c.submittedAt!.getTime() - endOf.get(c.interviewId)!) / 3_600_000),
    );
    const deltas: number[] = [];
    let agree = 0;
    let compared = 0;
    for (const c of mine) {
      const others = (groups.get(`${c.applicationId}:${c.stageId ?? ""}`) ?? []).filter(
        (o) => o.userId !== uid,
      );
      if (!others.length) continue;
      deltas.push(avgScore(c) - (mean(others.map(avgScore)) ?? 0));
      const maj = Math.sign(
        mean(
          others.map((o) => RECOMMENDATION_SCORE[(o.recommendation ?? "yes") as Recommendation]),
        ) ?? 0,
      );
      const me = Math.sign(RECOMMENDATION_SCORE[(c.recommendation ?? "yes") as Recommendation]);
      compared++;
      if (maj === 0 || maj === me) agree++;
    }
    out.push({
      user_id: uid,
      name: info.name,
      interviews: info.planned,
      scorecards_submitted: mine.length,
      pending: Math.max(0, info.planned - mine.length),
      median_hours_to_submit: round(median(hours), 1),
      within_24h_pct: mine.length
        ? Math.round((hours.filter((h) => h <= 24).length / mine.length) * 100)
        : null,
      mean_score: round(mean(mine.map(avgScore))),
      // negative = harsher than the rest of the panel on the same candidates, positive = more lenient
      versus_panel: round(mean(deltas)),
      consistency_sd: round(sd(deltas)),
      agrees_with_panel_pct: compared ? Math.round((agree / compared) * 100) : null,
      compared,
      // recorded interviews only; null when none has AI notes yet
      question_coverage_pct: (() => {
        const v = (sat.get(uid) ?? [])
          .map((i) => coverageOf.get(i))
          .filter((x): x is number => x !== undefined);
        return v.length ? Math.round(mean(v)!) : null;
      })(),
      interviewer_talk_share_pct: (() => {
        const v = (sat.get(uid) ?? [])
          .map((i) => talkOf.get(i))
          .filter((x): x is number => x !== undefined);
        return v.length ? Math.round(mean(v)!) : null;
      })(),
    });
  }
  out.sort((a, b) => b.pending - a.pending || a.name.localeCompare(b.name));
  await audit(actor, "interviewer_analytics.read", "workspace", actor.workspaceId, undefined, {
    people: out.length,
  });
  return { from: from.toISOString(), to: to.toISOString(), interviewers: out };
}

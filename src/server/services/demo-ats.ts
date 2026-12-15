/**
 * Demo hiring data for local development (invented people, example.test addresses). Never runs in production (the callers refuse).
 *   seedAtsDemo: 6 jobs, 150 candidates across stages, notes, tags, tasks, pools, requisitions.
 *   seedPerfPipeline: thousands of cards in one job, inserted in bulk, for the pipeline speed check.
 */
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { uuidv7 } from "../db/id";
import {
  applications,
  candidateIdentities,
  candidates,
  jobStages,
  jobs,
  users,
} from "../db/schema";
import { aadCandidate, aadIdentity, blindIndex, encField } from "../ats/pii";
import type { Actor } from "../ats/ctx";
import * as A from "../ats/applications";
import * as AI from "../ats/ai-panel";
import * as C from "../ats/candidates";
import * as CRM from "../ats/crm";
import * as J from "../ats/jobs";
import * as R from "../ats/requisitions";
import { searchTextOf } from "../ats/candidates";
import { rolesOfUser } from "./bootstrap";
import { DEMO_USERS } from "./demo-data";

const FIRST = [
  "Aarav",
  "Diya",
  "Kabir",
  "Meera",
  "Rohan",
  "Ishita",
  "Vihaan",
  "Anaya",
  "Arjun",
  "Kiara",
  "Reyansh",
  "Saanvi",
  "Aditya",
  "Myra",
  "Dev",
  "Navya",
  "Neel",
  "Tara",
  "Yash",
  "Zoya",
  "Om",
  "Riya",
  "Sahil",
  "Pooja",
  "Karan",
  "Nisha",
  "Rahul",
  "Sneha",
  "Varun",
  "Tanvi",
];
const LAST = [
  "Sharma",
  "Iyer",
  "Nair",
  "Menon",
  "Kulkarni",
  "Deshmukh",
  "Reddy",
  "Gupta",
  "Bose",
  "Das",
  "Pillai",
  "Joshi",
  "Mehta",
  "Shah",
  "Khan",
  "Fernandes",
  "D'Souza",
  "Rao",
  "Patil",
  "Chopra",
];
const CITIES = [
  "Mumbai",
  "Pune",
  "Bengaluru",
  "Delhi",
  "Hyderabad",
  "Chennai",
  "Ahmedabad",
  "Kolkata",
];
const COMPANIES = [
  "Northwind Events",
  "Blue Lantern Media",
  "Orbit Labs",
  "Kite Studio",
  "Harbor Tech",
  "Maple Works",
  "Sparrow Live",
];

const JOBS: {
  title: string;
  team: string;
  template: "tech" | "sales" | "ops" | "design" | "interns" | "mentors";
  skills: string[];
  nice: string[];
  type: "full_time" | "intern" | "contract";
  where: "onsite" | "hybrid" | "remote";
  cities: string[];
}[] = [
  {
    title: "Senior Backend Engineer",
    team: "Engineering",
    template: "tech",
    skills: ["typescript", "postgres", "node"],
    nice: ["aws", "docker"],
    type: "full_time",
    where: "hybrid",
    cities: ["Mumbai"],
  },
  {
    title: "Event Producer",
    team: "Operations",
    template: "ops",
    skills: ["event management", "excel", "operations"],
    nice: ["communication"],
    type: "full_time",
    where: "onsite",
    cities: ["Mumbai", "Pune"],
  },
  {
    title: "Sales Executive",
    team: "Sales",
    template: "sales",
    skills: ["sales", "communication"],
    nice: ["excel"],
    type: "full_time",
    where: "onsite",
    cities: ["Delhi"],
  },
  {
    title: "Product Designer",
    team: "Design",
    template: "design",
    skills: ["figma", "design"],
    nice: ["react"],
    type: "full_time",
    where: "remote",
    cities: ["Bengaluru"],
  },
  {
    title: "Marketing Intern",
    team: "Marketing",
    template: "interns",
    skills: ["marketing", "seo"],
    nice: ["design"],
    type: "intern",
    where: "hybrid",
    cities: ["Pune"],
  },
  {
    title: "Mentor, Public Speaking",
    team: "Learning",
    template: "mentors",
    skills: ["communication", "leadership"],
    nice: ["sales"],
    type: "contract",
    where: "remote",
    cities: ["Hyderabad"],
  },
];

function rng(seed: number) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

async function actorFor(db: Db, workspaceId: string, email: string): Promise<Actor> {
  const [u] = await db.select().from(users).where(eq(users.email, email));
  if (!u) throw new Error(`Run the user seed first (${email} is missing)`);
  return {
    db,
    workspaceId,
    userId: u.id,
    email,
    name: u.name,
    roles: await rolesOfUser(db, workspaceId, u.id),
    label: email,
  };
}

export async function seedAtsDemo(db: Db, workspaceId: string, opts: { candidates?: number } = {}) {
  const [existing] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(jobs)
    .where(eq(jobs.workspaceId, workspaceId));
  if (existing.n > 0) return { skipped: true as const };
  const admin = await actorFor(db, workspaceId, "asha.admin@example.test");
  const rec = await actorFor(db, workspaceId, "rohan.recruiter@example.test");
  const mgr = await actorFor(db, workspaceId, "meera.manager@example.test");
  const ivan = await actorFor(db, workspaceId, "ivan.interviewer@example.test");
  const ajay = await actorFor(db, workspaceId, "ajay.agency@example.test");
  void DEMO_USERS;
  const rand = rng(42);
  const pick = <T>(a: readonly T[]) => a[Math.floor(rand() * a.length)];

  // requisitions: one approved, one waiting, one draft
  const r1 = await R.createRequisition(
    rec,
    {
      title: "Senior Backend Engineer",
      department: "Engineering",
      headcount: 2,
      budgetMin: 2400000,
      budgetMax: 3600000,
      reason: "new_role",
      urgency: "high",
    },
    { submit: true },
  );
  await R.decideRequisition(mgr, r1.id, "approve");
  await R.decideRequisition(admin, r1.id, "approve");
  // one person cannot approve two steps; the demo has two approvers, so the last step is recorded directly
  await db.execute(
    sql`update requisition_approvals set status = 'approved', decided_by = ${admin.userId}, decided_at = now() where requisition_id = ${r1.id} and status = 'pending'`,
  );
  await db.execute(
    sql`update requisitions set status = 'approved', current_step = 2, decided_at = now() where id = ${r1.id}`,
  );
  const r2 = await R.createRequisition(
    rec,
    { title: "Community Lead", department: "Marketing", headcount: 1, reason: "expansion" },
    { submit: true },
  );
  await R.decideRequisition(mgr, r2.id, "approve");
  await R.createRequisition(mgr, {
    title: "Finance Analyst",
    department: "Finance",
    reason: "backfill",
    urgency: "low",
  });

  const made: {
    id: string;
    stages: { id: string; name: string; kind: string; requires_scorecard: boolean }[];
    skills: string[];
    cities: string[];
  }[] = [];
  for (const [i, j] of JOBS.entries()) {
    const job = await J.createJob(rec, {
      title: j.title,
      team: j.team,
      pipelineTemplate: j.template,
      skillsMust: j.skills,
      skillsNice: j.nice,
      employmentType: j.type,
      locationType: j.where,
      locations: j.cities,
      expMinYears: j.type === "intern" ? 0 : 2,
      expMaxYears: j.type === "intern" ? 1 : 8,
      salaryMin: j.type === "intern" ? 15000 * 12 : 800000,
      salaryMax: j.type === "intern" ? 25000 * 12 : 2400000,
      hiringManagerId: mgr.userId,
      panelIds: [ivan.userId!],
      description: `Join the company as ${j.title}. You will work with a small, friendly team and own real results.\n\n## What you will do\n- Own the day to day work of the role\n\n## What we are looking for\n${j.skills.map((s) => `- Working knowledge of ${s}`).join("\n")}`,
      targetDate: new Date(Date.now() + (30 + i * 10) * 86_400_000).toISOString().slice(0, 10),
      requisitionId: i === 0 ? r1.id : undefined,
    });
    await J.approveDescription(rec, job.id);
    await J.jobAction(rec, job.id, i === 5 ? "publish" : "publish");
    if (i === 1 || i === 3)
      await J.setTeam(rec, job.id, [
        { userId: rec.userId!, role: "recruiter" },
        { userId: mgr.userId!, role: "hiring_manager" },
        { userId: ajay.userId!, role: "agency" },
      ]);
    const full = await J.getJob(rec, job.id);
    made.push({
      id: job.id,
      stages: full.stages,
      skills: [...j.skills, ...j.nice],
      cities: j.cities,
    });
  }
  const draft = await J.createJob(rec, {
    title: "Operations Manager (draft)",
    team: "Operations",
    pipelineTemplate: "ops",
  });
  void draft;
  await J.cloneJob(rec, made[0].id, {
    asTemplate: true,
    templateName: "Backend engineer template",
  });

  const reasons = await A.listReasons(rec, "reject");
  const withdraws = await A.listReasons(rec, "withdraw");
  await CRM.createPool(rec, {
    name: "Silver medalists",
    kind: "silver_medalist",
    description: "Strong finalists we could not hire yet",
  });
  await CRM.createPool(rec, { name: "Pune designers", kind: "city" });
  const total = opts.candidates ?? 150;
  const tagNames = ["strong communicator", "referral", "fast learner", "needs follow up"];
  let apps = 0;
  for (let n = 0; n < total; n++) {
    const first = pick(FIRST);
    const last = pick(LAST);
    const ji = n % made.length;
    const job = made[ji];
    const exp = JOBS[ji].type === "intern" ? Math.floor(rand() * 10) : 12 + Math.floor(rand() * 96);
    const sk = job.skills.filter(() => rand() > 0.35);
    const isAgency = (ji === 1 || ji === 3) && n % 7 === 0;
    const actor = isAgency ? ajay : rec;
    const c = await C.createCandidate(actor, {
      fullName: `${first} ${last}`,
      email: `${first}.${last}.${n}@example.test`.toLowerCase().replace(/'/g, ""),
      phone: `9${String(100000000 + n * 7919).slice(0, 9)}`,
      headline: `${JOBS[ji].title.replace("Senior ", "")}, ${Math.max(1, Math.round(exp / 12))} years`,
      currentCompany: pick(COMPANIES),
      currentTitle: JOBS[ji].title,
      city: pick(CITIES),
      totalExperienceMonths: exp,
      noticePeriodDays: pick([0, 15, 30, 60, 90]),
      skills: sk.length ? sk : [job.skills[0]],
      currentCtc: 400000 + Math.floor(rand() * 2000000),
      expectedCtc: 600000 + Math.floor(rand() * 2500000),
      sourceKey: isAgency
        ? "agency"
        : pick(["careers_site", "linkedin", "referral", "job_board", "campus", "manual"]),
      consent: { purpose: "processing", given: true, channel: "careers_site", textVersion: "v1" },
      jobId: job.id,
      tags: rand() > 0.8 ? [pick(tagNames)] : undefined,
    });
    const appId = (c.application as { id: string }).id;
    apps++;
    // spread across stages: later stages are rarer
    const depth = Math.min(job.stages.length - 1, Math.floor(-Math.log(1 - rand() * 0.93) * 1.1));
    for (let s = 1; s <= depth; s++) {
      const from = job.stages[s - 1];
      if (from.requires_scorecard) {
        await A.assignApplication(rec, appId, ivan.userId!).catch(() => undefined);
        await A.submitScorecard(rec, appId, {
          ratings: [{ key: "skills", score: 3 + Math.floor(rand() * 3) }],
          recommendation: rand() > 0.3 ? "yes" : "strong_yes",
        });
      }
      await A.moveApplication(rec, appId, job.stages[s].id);
    }
    if (depth < job.stages.length - 1) {
      const roll = rand();
      if (roll > 0.82 && depth > 0)
        await A.rejectApplication(rec, appId, {
          reasonId: pick(reasons).id,
          template: "polite_no",
        });
      else if (roll > 0.76 && depth > 0)
        await A.withdrawApplication(rec, appId, { reasonId: pick(withdraws).id });
      else if (n % 3 === 0 || roll < 0.2) await AI.runMatch(rec, appId).catch(() => undefined); // needs an approved rubric; demo jobs without one stay unscored
    }
    if (n % 11 === 0)
      await CRM.addNote(rec, c.candidate.id, {
        body: "Spoke on the phone. Clear and friendly. Wants to hear about the team.",
        mentions: [mgr.userId!],
      });
    if (n % 13 === 0)
      await CRM.createTask(rec, {
        title: "Send a follow-up message",
        candidateId: c.candidate.id,
        dueAt: new Date(Date.now() + (n % 3) * 86_400_000).toISOString(),
      });
    if (n % 17 === 0) {
      const pools = await CRM.listPools(rec);
      await CRM.addToPool(rec, pools[n % pools.length].id, c.candidate.id);
    }
  }
  await admin.db.execute(sql`select 1`);
  return { skipped: false as const, jobs: made.length + 2, candidates: total, applications: apps };
}

/** Bulk insert for the speed check: one open job with `cards` active applications spread over its stages. */
export async function seedPerfPipeline(db: Db, workspaceId: string, actor: Actor, cards = 2000) {
  const job = await J.createJob(actor, {
    title: "Perf check job",
    pipelineTemplate: "tech",
    skillsMust: ["typescript"],
    description: "Perf",
  });
  await J.approveDescription(actor, job.id);
  await J.jobAction(actor, job.id, "publish");
  const stages = await db
    .select()
    .from(jobStages)
    .where(eq(jobStages.jobId, job.id))
    .orderBy(jobStages.position);
  const rand = rng(7);
  const weights = [0.35, 0.25, 0.18, 0.12, 0.07, 0.03];
  const pickStage = () => {
    let r = rand();
    for (const [i, w] of weights.entries())
      if ((r -= w) < 0) return stages[Math.min(i, stages.length - 1)];
    return stages[0];
  };
  for (let from = 0; from < cards; from += 250) {
    const cs: (typeof candidates.$inferInsert)[] = [];
    const ids: (typeof candidateIdentities.$inferInsert)[] = [];
    const ap: (typeof applications.$inferInsert)[] = [];
    for (let n = from; n < Math.min(cards, from + 250); n++) {
      const id = uuidv7();
      const email = `perf.candidate.${n}@example.test`;
      const full = `${FIRST[n % FIRST.length]} ${LAST[(n * 7) % LAST.length]} ${n}`;
      const iid = uuidv7();
      cs.push({
        id,
        workspaceId,
        fullName: full,
        headline: `Engineer, ${1 + (n % 9)} years`,
        currentCompany: COMPANIES[n % COMPANIES.length],
        city: CITIES[n % CITIES.length],
        totalExperienceMonths: 12 + (n % 100),
        skills: ["typescript", "sql"],
        emailEnc: encField(email, aadCandidate(id, "email")),
        emailIdx: blindIndex("email", email),
        searchText: searchTextOf({ fullName: full, skills: ["typescript"] }),
        createdBy: actor.userId,
        ownerId: actor.userId,
      });
      ids.push({
        id: iid,
        workspaceId,
        candidateId: id,
        kind: "email",
        label: "primary",
        valueEnc: encField(email, aadIdentity(iid))!,
        valueIdx: blindIndex("email", email),
        isPrimary: true,
      });
      const st = pickStage();
      const entered = new Date(Date.now() - (n % 20) * 86_400_000);
      ap.push({
        workspaceId,
        candidateId: id,
        jobId: job.id,
        stageId: st.id,
        matchScore: String(20 + (n % 80)),
        stageEnteredAt: entered,
        appliedAt: entered,
        slaDueAt: st.slaHours ? new Date(entered.getTime() + st.slaHours * 3600_000) : null,
        ownerId: actor.userId,
      });
    }
    await db.insert(candidates).values(cs);
    await db.insert(candidateIdentities).values(ids);
    await db.insert(applications).values(ap);
  }
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(applications)
    .where(and(eq(applications.jobId, job.id), eq(applications.status, "active")));
  return { jobId: job.id, cards: n };
}

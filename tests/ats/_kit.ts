/* eslint-disable @typescript-eslint/no-explicit-any */
import type { TestDb } from "../helpers/setup-test-db";
import { setUserRoles, upsertUser } from "../../src/server/services/bootstrap";
import type { Actor } from "../../src/server/ats/ctx";
import type { RoleKey } from "../../src/lib/roles";
import * as J from "../../src/server/ats/jobs";
import * as C from "../../src/server/ats/candidates";
import * as A from "../../src/server/ats/applications";

export const PEOPLE: Record<string, { email: string; name: string; role: RoleKey }> = {
  admin: { email: "asha.admin@example.test", name: "Asha Admin", role: "magnet_admin" },
  recruiter: { email: "rohan.recruiter@example.test", name: "Rohan Recruiter", role: "recruiter" },
  manager: { email: "meera.manager@example.test", name: "Meera Manager", role: "hiring_manager" },
  manager2: { email: "mohan.manager@example.test", name: "Mohan Manager", role: "hiring_manager" },
  interviewer: {
    email: "ivan.interviewer@example.test",
    name: "Ivan Interviewer",
    role: "interviewer",
  },
  coordinator: {
    email: "cara.coordinator@example.test",
    name: "Cara Coordinator",
    role: "coordinator",
  },
  agency: { email: "ajay.agency@example.test", name: "Ajay Agency", role: "agency" },
  viewer: { email: "vera.viewer@example.test", name: "Vera Viewer", role: "viewer" },
};

export async function makeActors(t: TestDb) {
  const out = {} as Record<keyof typeof PEOPLE, Actor>;
  for (const [k, p] of Object.entries(PEOPLE)) {
    const u = await upsertUser(t.db, { email: p.email, name: p.name });
    await setUserRoles(t.db, t.workspaceId, u.id, [p.role]);
    (out as any)[k] = {
      db: t.db,
      workspaceId: t.workspaceId,
      userId: u.id,
      email: p.email,
      name: p.name,
      roles: [p.role],
      label: p.email,
    } satisfies Actor;
  }
  return out;
}

export async function openJob(a: Actor, over: Partial<J.JobInput> = {}) {
  const job = await J.createJob(a, {
    title: "Backend Engineer",
    team: "Engineering",
    skillsMust: ["typescript", "sql"],
    pipelineTemplate: "tech",
    description: "Build things.",
    ...over,
  });
  await J.approveDescription(a, job.id);
  return J.jobAction(a, job.id, "publish");
}

let n = 0;
export async function newCandidate(a: Actor, over: Partial<C.CandidateInput> = {}) {
  n++;
  const r = await C.createCandidate(a, {
    fullName: `Test Person ${n}`,
    email: `person${n}-${Date.now()}@example.test`,
    phone: `98${String(10000000 + n).slice(0, 8)}`,
    skills: ["typescript"],
    ...over,
  });
  return r.candidate;
}

export async function stageByName(a: Actor, jobId: string, name: string) {
  const j = await J.getJob(a, jobId);
  const s = j.stages.find((x) => x.name === name);
  if (!s) throw new Error(`no stage ${name}`);
  return s;
}
export async function reasonId(a: Actor, kind: "reject" | "withdraw" = "reject") {
  return (await A.listReasons(a, kind))[0].id;
}

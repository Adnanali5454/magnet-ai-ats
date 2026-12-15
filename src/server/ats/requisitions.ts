/** Requisitions: request form, configurable approval chain (manager, department head, HR), status and audit. */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { requisitionApprovals, requisitions } from "../db/schema";
import { rolesOfUser } from "../services/bootstrap";
import { getOrgCache } from "../hris/org-cache";
import { getSetting, setSetting } from "../services/settings";
import { URGENCIES, REQUISITION_REASONS, DEFAULT_APPROVAL_CHAIN } from "@/lib/ats";
import { ROLE_KEYS } from "@/lib/roles";
import {
  E,
  audit,
  isUniqueViolation,
  fire,
  formatCode,
  has,
  need,
  uuidOr404,
  type Actor,
} from "./ctx";

export const ChainStep = z.object({
  key: z.string().min(1).max(40),
  label: z.string().min(1).max(60),
  role: z.enum(ROLE_KEYS),
  userId: z.string().uuid().optional(),
});
export type ChainStep = z.infer<typeof ChainStep>;

export const RequisitionInput = z.object({
  title: z.string().min(2).max(160),
  department: z.string().min(1).max(120),
  designation: z.string().max(120).optional(),
  grade: z.string().max(60).optional(),
  headcount: z.number().int().min(1).max(500).default(1),
  budgetMin: z.number().min(0).optional(),
  budgetMax: z.number().min(0).optional(),
  budgetCurrency: z.string().length(3).default("INR"),
  reason: z.enum(REQUISITION_REASONS),
  reasonNote: z.string().max(2000).optional(),
  urgency: z.enum(URGENCIES).default("normal"),
  /** optional named approvers per step key, for example { manager: "<user id>" } */
  approvers: z.record(z.string(), z.string().uuid()).optional(),
});
export type RequisitionInput = z.input<typeof RequisitionInput>;

const SETTING = "requisitions.approval_chain";

export async function getApprovalChain(
  actor: Pick<Actor, "db" | "workspaceId">,
): Promise<ChainStep[]> {
  const raw = await getSetting(actor.db, actor.workspaceId, SETTING);
  if (raw) {
    try {
      const p = z.array(ChainStep).min(1).safeParse(JSON.parse(raw));
      if (p.success) return p.data;
    } catch {
      /* fall through to default */
    }
  }
  return DEFAULT_APPROVAL_CHAIN.map((s) => ({ ...s })) as ChainStep[];
}

export async function setApprovalChain(actor: Actor, chain: ChainStep[]) {
  need(actor, "settings.manage");
  const parsed = z.array(ChainStep).min(1).max(6).parse(chain);
  const before = await getApprovalChain(actor);
  await setSetting(actor.db, actor.workspaceId, SETTING, JSON.stringify(parsed), {
    userId: actor.userId ?? undefined,
  });
  await audit(actor, "requisition.chain_changed", "settings", SETTING, before, parsed);
  return parsed;
}

/** Departments, designations, grades and branches from the HRIS org copy. Magnet never keeps its own org. */
export async function orgOptions(actor: Actor) {
  const names = async (kind: "departments" | "designations" | "grades" | "branches") => {
    const c = await getOrgCache<Record<string, unknown>>(actor.db, actor.workspaceId, kind);
    return (c?.items ?? [])
      .map((i) => String(i.name ?? i.id ?? ""))
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
  };
  const [departments, designations, grades, branches] = await Promise.all([
    names("departments"),
    names("designations"),
    names("grades"),
    names("branches"),
  ]);
  const c = await getOrgCache(actor.db, actor.workspaceId, "departments");
  return { departments, designations, grades, branches, fetchedAt: c?.fetchedAt ?? null };
}

type Row = typeof requisitions.$inferSelect;
type Appr = typeof requisitionApprovals.$inferSelect;

const view = (r: Row, approvals?: Appr[]) => ({
  id: r.id,
  code: r.code,
  title: r.title,
  department: r.department,
  designation: r.designation,
  grade: r.grade,
  headcount: r.headcount,
  budget_min: r.budgetMin == null ? null : Number(r.budgetMin),
  budget_max: r.budgetMax == null ? null : Number(r.budgetMax),
  budget_currency: r.budgetCurrency,
  reason: r.reason,
  reason_note: r.reasonNote,
  urgency: r.urgency,
  status: r.status,
  current_step: r.currentStep,
  requested_by: r.requestedBy,
  submitted_at: r.submittedAt?.toISOString() ?? null,
  decided_at: r.decidedAt?.toISOString() ?? null,
  created_at: r.createdAt.toISOString(),
  ...(approvals
    ? {
        approvals: approvals.map((a) => ({
          step: a.step,
          key: a.stepKey,
          label: a.label,
          role: a.approverRole,
          approver_user_id: a.approverUserId,
          status: a.status,
          decided_by: a.decidedBy,
          decided_at: a.decidedAt?.toISOString() ?? null,
          comment: a.comment,
        })),
      }
    : {}),
});
export type RequisitionView = ReturnType<typeof view>;

function canSee(actor: Actor, r: Row, approvals: Appr[]) {
  if (has(actor, "magnet_admin", "recruiter", "viewer")) return true;
  if (r.requestedBy === actor.userId) return true;
  return approvals.some(
    (a) =>
      a.approverUserId === actor.userId ||
      a.decidedBy === actor.userId ||
      (a.status === "pending" &&
        a.step === r.currentStep &&
        !a.approverUserId &&
        has(actor, a.approverRole as never)),
  );
}

async function load(actor: Actor, id: string) {
  const [r] = await actor.db
    .select()
    .from(requisitions)
    .where(
      and(
        eq(requisitions.id, uuidOr404(id, "requisition")),
        eq(requisitions.workspaceId, actor.workspaceId),
      ),
    );
  if (!r) throw E.notFound("No such requisition");
  const approvals = await actor.db
    .select()
    .from(requisitionApprovals)
    .where(eq(requisitionApprovals.requisitionId, r.id))
    .orderBy(asc(requisitionApprovals.step));
  if (!canSee(actor, r, approvals)) throw E.notFound("No such requisition");
  return { r, approvals };
}

async function nextCode(actor: Actor) {
  const [{ n }] = await actor.db
    .select({ n: sql<number>`count(*)::int` })
    .from(requisitions)
    .where(eq(requisitions.workspaceId, actor.workspaceId));
  return formatCode("REQ", n + 1);
}

export async function createRequisition(
  actor: Actor,
  rawInput: RequisitionInput,
  opts: { submit?: boolean } = {},
) {
  need(actor, "requisitions.create");
  const input = RequisitionInput.parse(rawInput);
  if (input.budgetMin != null && input.budgetMax != null && input.budgetMin > input.budgetMax)
    throw E.invalid("Budget minimum is higher than the maximum");
  if (Object.keys(input.approvers ?? {}).length && !has(actor, "magnet_admin"))
    throw E.forbidden("Only a Magnet Admin can name approvers; the configured chain applies");
  let row: Row | undefined;
  for (let attempt = 0; attempt < 3 && !row; attempt++) {
    try {
      [row] = await actor.db
        .insert(requisitions)
        .values({
          workspaceId: actor.workspaceId,
          code: await nextCode(actor),
          title: input.title,
          department: input.department,
          designation: input.designation,
          grade: input.grade,
          headcount: input.headcount,
          budgetMin: input.budgetMin?.toString(),
          budgetMax: input.budgetMax?.toString(),
          budgetCurrency: input.budgetCurrency,
          reason: input.reason,
          reasonNote: input.reasonNote,
          urgency: input.urgency,
          requestedBy: actor.userId,
          chain: { approvers: input.approvers ?? {} },
        })
        .returning();
    } catch (e) {
      if (attempt === 2 || !isUniqueViolation(e, "requisitions_code_uq")) throw e;
    }
  }
  if (!row) throw E.conflict("Could not allocate a requisition code");
  await audit(actor, "requisition.created", "requisition", row.id, undefined, view(row));
  await fire(actor, "requisition.created", {
    requisition_id: row.id,
    code: row.code,
    title: row.title,
  });
  if (opts.submit) return submitRequisition(actor, row.id);
  return view(row, []);
}

export async function submitRequisition(actor: Actor, id: string) {
  const { r } = await load(actor, id);
  if (r.requestedBy !== actor.userId && !has(actor, "magnet_admin"))
    throw E.forbidden("Only the person who asked can submit this requisition");
  if (!["draft", "rejected"].includes(r.status))
    throw E.conflict(`A ${r.status.replace("_", " ")} requisition cannot be submitted`);
  const chain = await getApprovalChain(actor);
  const named = ((r.chain as { approvers?: Record<string, string> }).approvers ?? {}) as Record<
    string,
    string
  >;
  for (const s of chain) {
    const uid = named[s.key];
    if (!uid) continue;
    const held = await rolesOfUser(actor.db, actor.workspaceId, uid);
    if (!held.includes(s.role as never) && !held.includes("magnet_admin"))
      throw E.invalid(`The person named for ${s.label} does not hold the ${s.role} role`);
  }
  await actor.db.delete(requisitionApprovals).where(eq(requisitionApprovals.requisitionId, r.id));
  await actor.db.insert(requisitionApprovals).values(
    chain.map((s, i) => ({
      workspaceId: actor.workspaceId,
      requisitionId: r.id,
      step: i,
      stepKey: s.key,
      label: s.label,
      approverRole: s.role,
      approverUserId: named[s.key] ?? s.userId ?? null,
    })),
  );
  const [row] = await actor.db
    .update(requisitions)
    .set({
      status: "pending_approval",
      currentStep: 0,
      submittedAt: new Date(),
      decidedAt: null,
      chain: { steps: chain, approvers: named },
    })
    .where(eq(requisitions.id, r.id))
    .returning();
  await audit(
    actor,
    "requisition.submitted",
    "requisition",
    r.id,
    { status: r.status },
    { status: row.status },
  );
  return get(actor, r.id);
}

export async function decideRequisition(
  actor: Actor,
  id: string,
  decision: "approve" | "reject",
  comment?: string,
) {
  need(actor, "requisitions.approve");
  const { r, approvals } = await load(actor, id);
  if (r.status !== "pending_approval")
    throw E.conflict("This requisition is not waiting for approval");
  if (r.requestedBy === actor.userId) throw E.forbidden("You cannot approve your own requisition");
  const step = approvals.find((a) => a.step === r.currentStep);
  if (!step) throw E.conflict("No pending approval step");
  const mayAct = step.approverUserId
    ? step.approverUserId === actor.userId || has(actor, "magnet_admin")
    : has(actor, step.approverRole as never) || has(actor, "magnet_admin");
  if (!mayAct) throw E.forbidden(`This step (${step.label}) is waiting for someone else`);
  if (decision === "reject" && !comment?.trim()) throw E.invalid("Say why you are rejecting it");
  if (approvals.some((x) => x.step < step.step && x.decidedBy === actor.userId))
    throw E.forbidden("You already approved an earlier step of this requisition");
  const now = new Date();
  let status = r.status;
  let currentStep = r.currentStep;
  if (decision === "reject") status = "rejected";
  else if (r.currentStep + 1 >= approvals.length) status = "approved";
  else currentStep = r.currentStep + 1;
  await actor.db.transaction(async (tx) => {
    const a1 = await tx
      .update(requisitionApprovals)
      .set({
        status: decision === "approve" ? "approved" : "rejected",
        decidedBy: actor.userId,
        decidedAt: now,
        comment,
      })
      .where(and(eq(requisitionApprovals.id, step.id), eq(requisitionApprovals.status, "pending")))
      .returning({ id: requisitionApprovals.id });
    const a2 = a1.length
      ? await tx
          .update(requisitions)
          .set({ status, currentStep, decidedAt: status === r.status ? null : now })
          .where(
            and(
              eq(requisitions.id, r.id),
              eq(requisitions.status, "pending_approval"),
              eq(requisitions.currentStep, r.currentStep),
            ),
          )
          .returning({ id: requisitions.id })
      : [];
    if (!a1.length || !a2.length)
      throw E.conflict("Someone else just decided this step: refresh and check again");
  });
  await audit(
    actor,
    `requisition.${decision === "approve" ? "step_approved" : "rejected"}`,
    "requisition",
    r.id,
    { status: r.status, step: step.stepKey },
    { status, comment },
  );
  if (status === "approved")
    await fire(actor, "requisition.approved", { requisition_id: r.id, code: r.code });
  if (status === "rejected")
    await fire(actor, "requisition.rejected", { requisition_id: r.id, code: r.code });
  return get(actor, r.id);
}

export async function cancelRequisition(actor: Actor, id: string) {
  const { r } = await load(actor, id);
  if (r.requestedBy !== actor.userId && !has(actor, "magnet_admin"))
    throw E.forbidden("Only the person who asked can cancel this requisition");
  if (["approved", "cancelled", "closed"].includes(r.status))
    throw E.conflict("This requisition is already final");
  await actor.db
    .update(requisitions)
    .set({ status: "cancelled", decidedAt: new Date() })
    .where(eq(requisitions.id, r.id));
  await audit(
    actor,
    "requisition.cancelled",
    "requisition",
    r.id,
    { status: r.status },
    { status: "cancelled" },
  );
  return get(actor, r.id);
}

export async function get(actor: Actor, id: string) {
  need(actor, "requisitions.view");
  const { r, approvals } = await load(actor, id);
  return view(r, approvals);
}

export async function listRequisitions(
  actor: Actor,
  q: { status?: string; mine?: boolean; waiting_for_me?: boolean; limit?: number } = {},
) {
  need(actor, "requisitions.view");
  const me = actor.userId ?? "00000000-0000-0000-0000-000000000000";
  const myRoles = actor.roles.length
    ? sql.join(
        actor.roles.map((x) => sql`${x}`),
        sql`, `,
      )
    : sql`''`;
  const isAdmin = has(actor, "magnet_admin");
  // the visibility rules run in SQL so the limit counts only rows the person may see
  const visible = has(actor, "magnet_admin", "recruiter", "viewer")
    ? undefined
    : sql`(${requisitions.requestedBy} = ${me} or exists (select 1 from requisition_approvals ra where ra.requisition_id = ${requisitions.id}
        and (ra.approver_user_id = ${me} or ra.decided_by = ${me}
          or (ra.status = 'pending' and ra.step = ${requisitions.currentStep} and ra.approver_user_id is null and ra.approver_role in (${myRoles})))))`;
  const waiting = q.waiting_for_me
    ? sql`(${requisitions.status} = 'pending_approval' and ${requisitions.requestedBy} is distinct from ${me} and exists (select 1 from requisition_approvals ra where ra.requisition_id = ${requisitions.id}
        and ra.step = ${requisitions.currentStep} and (ra.approver_user_id = ${me}
          or (ra.approver_user_id is null and (${isAdmin} or ra.approver_role in (${myRoles}))))))`
    : undefined;
  const rows = await actor.db
    .select()
    .from(requisitions)
    .where(
      and(
        eq(requisitions.workspaceId, actor.workspaceId),
        q.status ? eq(requisitions.status, q.status) : undefined,
        q.mine ? eq(requisitions.requestedBy, me) : undefined,
        visible,
        waiting,
      ),
    )
    .orderBy(desc(requisitions.createdAt))
    .limit(Math.min(q.limit ?? 100, 200));
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const apps = await actor.db
    .select()
    .from(requisitionApprovals)
    .where(inArray(requisitionApprovals.requisitionId, ids))
    .orderBy(asc(requisitionApprovals.step));
  const out: RequisitionView[] = [];
  for (const r of rows) {
    const a = apps.filter((x) => x.requisitionId === r.id);
    if (!canSee(actor, r, a)) continue;
    if (q.mine && r.requestedBy !== actor.userId) continue;
    if (q.waiting_for_me && !waitingForMe(actor, r, a)) continue;
    out.push(view(r, a));
  }
  return out;
}

function waitingForMe(actor: Actor, r: Row, approvals: Appr[]) {
  if (r.status !== "pending_approval" || r.requestedBy === actor.userId) return false;
  const s = approvals.find((a) => a.step === r.currentStep);
  if (!s) return false;
  return s.approverUserId
    ? s.approverUserId === actor.userId
    : has(actor, s.approverRole as never) || has(actor, "magnet_admin");
}

/** Home page: requisitions waiting for this person. */
export async function approvalsWaitingCount(actor: Actor): Promise<number> {
  if (!has(actor, "magnet_admin", "hiring_manager")) return 0;
  const list = await listRequisitions(actor, { status: "pending_approval", waiting_for_me: true });
  return list.length;
}

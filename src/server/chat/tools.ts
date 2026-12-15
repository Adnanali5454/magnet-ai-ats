/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * The closed tool set of Ask Magnet (plan 9.4). Tools are Magnet's own MCP tools, run as the signed-in person with their roles (each tool
 * checks permissions and data scope itself). Nothing outside ASK_TOOLS can run. Arguments are parsed with the tool's own zod schema; for
 * changes the model only names what it wants (candidate ids, a stage name) and the server builds the real call, shows it on a confirmation
 * card as a dry run and runs it only when the person clicks. What goes back to the model is scrubbed: no contact details, no pay, and
 * text that looks like an instruction is cut out.
 */
import { sql } from "drizzle-orm";
import { z } from "zod";
import { applicationScope, candidateScope } from "../ats/access";
import { stageMatch } from "../analytics/pipeline";
import { maskIdentityRows } from "../screening/blind";
import { AtsError, E, need, type Actor } from "../ats/ctx";
import { neutralise, scanText } from "../intake/security";
import { listStaticTools, type McpToolDef } from "../mcp/registry";
import type { KeyAuth } from "../rest/keys";
import "../mcp/tools";
import { PROTECTED_TOOL_MESSAGE, protectedInSearchArgs } from "./sensitive";

export interface AskTool {
  name: string;
  kind: "read" | "write";
  /** plain sentence for the settings page and the model */
  summary: string;
  /** argument shape shown to the model (write tools: what the model names; the server builds the real call) */
  args: string;
}

export const ASK_TOOLS: readonly AskTool[] = [
  {
    name: "jobs_list",
    kind: "read",
    summary: "List jobs you can see",
    args: '{"status":"open"|"draft"|"closed"?,"q":text?,"limit":1-25?}',
  },
  {
    name: "jobs_get",
    kind: "read",
    summary: "Open one job: stages, team, skills",
    args: '{"id":uuid}',
  },
  {
    name: "jobs_pipeline",
    kind: "read",
    summary: "Candidates per stage of one job",
    args: '{"id":uuid}',
  },
  {
    name: "candidates_search",
    kind: "read",
    summary: "Find candidates by words, skill, city",
    args: '{"q":text?,"skill":text?,"city":text?,"job_id":uuid?,"limit":1-25?}',
  },
  {
    name: "candidates_get",
    kind: "read",
    summary: "Open one candidate (no contact or pay shown to the assistant)",
    args: '{"id":uuid}',
  },
  {
    name: "applications_list",
    kind: "read",
    summary: "Applications with stage and score",
    args: '{"job_id":uuid?,"stage_id":uuid?,"status":"active"?,"min_score":number?,"limit":1-25?}',
  },
  {
    name: "applications_ai_panel",
    kind: "read",
    summary: "Stored match score, evidence and next step",
    args: '{"id":application uuid}',
  },
  { name: "pools_list", kind: "read", summary: "Talent pools", args: "{}" },
  { name: "tasks_list", kind: "read", summary: "Your open tasks", args: '{"status":"open"?}' },
  { name: "rejection_reasons", kind: "read", summary: "Reasons used when rejecting", args: "{}" },
  {
    name: "search_candidates",
    kind: "read",
    summary: "Search everyone by meaning and words",
    args: '{"q":text,"limit":1-25?,"city":text?,"skills":[text]?,"consent":"future_jobs"?}',
  },
  {
    name: "rediscover_for_job",
    kind: "read",
    summary: "Past candidates who may fit a job (consent for future jobs only)",
    args: '{"job_id":uuid,"limit":1-25?}',
  },
  {
    name: "analytics_stage_counts",
    kind: "read",
    summary: "How many candidates are in each stage, per open job",
    args: '{"stage":text?,"job_id":uuid?}',
  },
  {
    name: "analytics_stuck_candidates",
    kind: "read",
    summary: "Candidates waiting too long in a stage",
    args: '{"days":1-180?,"job_id":uuid?,"limit":1-25?}',
  },
  { name: "analytics_funnel", kind: "read", summary: "Funnel of one job", args: '{"job_id":uuid}' },
  {
    name: "analytics_sources",
    kind: "read",
    summary: "Applications by source",
    args: '{"days":1-730?}',
  },
  {
    name: "applications_bulk_move",
    kind: "write",
    summary: "Move candidates to a stage (confirmation card)",
    args: '{"application_ids":[uuid],"stage":"stage name"}',
  },
  {
    name: "applications_move",
    kind: "write",
    summary: "Move one candidate to a stage (confirmation card)",
    args: '{"application_id":uuid,"stage":"stage name"}',
  },
  {
    name: "applications_create",
    kind: "write",
    summary: "Put a candidate into a job (confirmation card)",
    args: '{"candidate_id":uuid,"job_id":uuid}',
  },
  {
    name: "rediscovery_add_to_job",
    kind: "write",
    summary: "Add past candidates to a job (confirmation card)",
    args: '{"job_id":uuid,"candidate_ids":[uuid]}',
  },
  {
    name: "candidates_add_tag",
    kind: "write",
    summary: "Tag a candidate (confirmation card)",
    args: '{"id":uuid,"tag":text}',
  },
  {
    name: "pools_add_member",
    kind: "write",
    summary: "Add a candidate to a pool (confirmation card)",
    args: '{"pool_id":uuid,"candidate_id":uuid}',
  },
  {
    name: "tasks_create",
    kind: "write",
    summary: "Create a task (confirmation card)",
    args: '{"title":text,"candidate_id":uuid?,"due_at":iso time?}',
  },
];
export const ASK_TOOL_NAMES = new Set(ASK_TOOLS.map((t) => t.name));
export const toolByName = (n: string) => ASK_TOOLS.find((t) => t.name === n);

export function enabledTools(disabled: readonly string[]): AskTool[] {
  return ASK_TOOLS.filter((t) => !disabled.includes(t.name));
}

/** The API-key-like identity a chat tool call runs under: the signed-in person, labelled so the audit log shows it came from Ask Magnet. */
export function chatAuth(actor: Actor): KeyAuth {
  return {
    keyId: `ask:${actor.userId}`,
    keyName: "ask-magnet",
    workspaceId: actor.workspaceId,
    scopes: ["read", "write"],
    rateLimitPerMin: 600,
    user: { id: actor.userId!, email: actor.email, name: actor.name, roles: actor.roles },
  };
}

function def(name: string): McpToolDef {
  const d = listStaticTools().find((t) => t.name === name);
  if (!d) throw new AtsError(500, "tool_missing", `Tool ${name} is not available`);
  return d;
}

export class ToolRefused extends Error {}
/** Tools that search or list people: their text, skill and filter arguments may never name a protected attribute. */
const SEARCH_TOOLS = new Set(["candidates_search", "search_candidates", "rediscover_for_job"]);

function assertAllowed(name: string, disabled: readonly string[], kind?: "read" | "write") {
  const t = toolByName(name);
  if (!t || disabled.includes(name))
    throw new ToolRefused(`The tool "${name.slice(0, 60)}" is not available to Ask Magnet`);
  if (kind && t.kind !== kind) throw new ToolRefused(`The tool "${name}" cannot be used that way`);
  return t;
}

/** Run a tool the model asked for. Returns the raw result (the caller scrubs it before the model sees it). */
export async function runTool(
  actor: Actor,
  name: string,
  rawArgs: unknown,
  disabled: readonly string[],
  opts: { dryRun?: boolean; kind?: "read" | "write" } = {},
): Promise<unknown> {
  const t = assertAllowed(name, disabled, opts.kind);
  const d = def(name);
  const args: Record<string, unknown> = {
    ...(typeof rawArgs === "object" && rawArgs ? (rawArgs as object) : {}),
  };
  if (typeof args.limit === "number") args.limit = Math.min(25, args.limit);
  if (t.kind === "read") delete args.dry_run;
  else args.dry_run = opts.dryRun !== false;
  if (SEARCH_TOOLS.has(name) && protectedInSearchArgs(args))
    throw new ToolRefused(PROTECTED_TOOL_MESSAGE);
  const parsed = d.input ? d.input.parse(args) : args;
  return d.run(parsed, { db: actor.db, auth: chatAuth(actor) });
}

// ---- what the model gets to see ---------------------------------------------------------------------------------------------------

const DROP_KEYS =
  /^(email|phone|emails|phones|current_ctc|expected_ctc|ctc|salary|salary_min|salary_max|address|date_of_birth|dob|resume_url|file_url|content|storage_key|password|token|secret|notes|body|identities|links)$/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE = /(?<![\w])(?:\+?\d[\d\s().-]{8,}\d)(?![\w])/g;

export interface Sanitised {
  json: string;
  flagged: boolean;
  findings: string[];
  value: unknown;
}

/** Scrub a tool result: contact and pay fields removed, identifiers masked, instruction-like text cut out and counted. */
export function sanitiseForModel(result: unknown, maxChars = 14_000): Sanitised {
  let flagged = false;
  const findings: string[] = [];
  const walk = (v: unknown, key = ""): unknown => {
    if (v == null) return v;
    if (typeof v === "string") {
      let s = v.replace(EMAIL, "[email]").replace(PHONE, "[phone]");
      if (s.length >= 12) {
        const hits = scanText(s);
        if (hits.length) {
          flagged = true;
          for (const h of hits) findings.push(h.patternId ?? h.kind);
        }
        const n = neutralise(s);
        if (n.removed) {
          flagged = true;
          s = n.text;
        } else s = n.text;
      }
      return s.slice(0, 600);
    }
    if (Array.isArray(v)) return v.slice(0, 40).map((x) => walk(x, key));
    if (typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (DROP_KEYS.test(k)) continue;
        out[k] = walk(x, k);
      }
      return out;
    }
    return v;
  };
  const value = walk(result);
  let json = JSON.stringify(value);
  if (json.length > maxChars) json = `${json.slice(0, maxChars)} ... (cut)`;
  return { json, flagged, findings: [...new Set(findings)], value };
}

// ---- write proposals --------------------------------------------------------------------------------------------------------------

export interface PlanStep {
  tool: string;
  args: Record<string, unknown>;
}
export interface CardItem {
  label: string;
  from?: string | null;
  to?: string | null;
  ok: boolean;
  note?: string;
}
export interface Proposal {
  title: string;
  steps: PlanStep[];
  items: CardItem[];
  effects: string[];
  blocked: number;
}

const idList = z.array(z.string().uuid()).min(1).max(100);

/** Candidate and job names for card labels, limited to what the person may see. */
async function namesFor(actor: Actor, applicationIds: string[]) {
  const aps = applicationScope(actor, "ap");
  const rows = await actor.db.execute<{
    id: string;
    job_id: string;
    candidate_id: string;
    full_name: string;
    job_title: string;
    stage: string | null;
  }>(sql`
    select ap.id, ap.job_id, ap.candidate_id, c.full_name, j.title job_title, js.name stage
    from applications ap join candidates c on c.id = ap.candidate_id join jobs j on j.id = ap.job_id left join job_stages js on js.id = ap.stage_id
    where ap.workspace_id = ${actor.workspaceId} and ap.id in (${sql.join(
      applicationIds.map((i) => sql`${i}`),
      sql`, `,
    )})
      ${aps ? sql`and ${aps}` : sql``}`);
  const shown = await maskIdentityRows(
    actor.db,
    actor,
    [...rows],
    (r) => ({ applicationId: r.id, candidateId: r.candidate_id }),
    (r, alias) => ({ ...r, full_name: alias }),
  );
  return new Map(shown.map((r) => [r.id, r]));
}

async function stageIdFor(
  actor: Actor,
  jobId: string,
  stageName: string,
): Promise<{ id: string; name: string } | null> {
  const [r] = await actor.db.execute<{ id: string; name: string }>(
    sql`select id, name from job_stages where job_id = ${jobId} and workspace_id = ${actor.workspaceId} and ${stageMatch("name", stageName)} order by (lower(name) = ${stageName.trim().toLowerCase()}) desc, position limit 1`,
  );
  return r ?? null;
}

/** A candidate's name for a card, checked against the person's data scope and alias-masked when blind mode applies. Throws for ids out of scope. */
async function candidateLabel(actor: Actor, candidateId: string): Promise<string> {
  const [raw] = await actor.db.execute<{ full_name: string }>(sql`
    select c.full_name from candidates c
    where c.id = ${candidateId} and c.workspace_id = ${actor.workspaceId}
      ${candidateScope(actor, "c") ? sql`and ${candidateScope(actor, "c")}` : sql``}`);
  if (!raw) throw E.notFound("I could not find that candidate");
  const [row] = await maskIdentityRows(
    actor.db,
    actor,
    [raw],
    () => ({ candidateId }),
    (r, alias) => ({ ...r, full_name: alias }),
  );
  return row.full_name;
}

export async function buildProposal(
  actor: Actor,
  name: string,
  raw: unknown,
  disabled: readonly string[],
): Promise<Proposal> {
  assertAllowed(name, disabled, "write");
  const a = (typeof raw === "object" && raw ? raw : {}) as Record<string, any>;
  const effects = [
    "Nothing happens until you press Confirm.",
    "Stage and permission rules still apply.",
  ];
  if (name === "applications_bulk_move" || name === "applications_move") {
    const ids = idList.parse(name === "applications_move" ? [a.application_id] : a.application_ids);
    const stage = z.string().trim().min(1).max(80).parse(a.stage);
    const names = await namesFor(actor, ids);
    const byJob = new Map<string, string[]>();
    const items: CardItem[] = [];
    for (const id of ids) {
      const n = names.get(id);
      if (!n) {
        items.push({
          label: "A candidate you cannot see",
          ok: false,
          note: "Not found or not yours",
        });
        continue;
      }
      const found = await stageIdFor(actor, n.job_id, stage);
      const sid = found?.id;
      if (!sid) {
        items.push({
          label: `${n.full_name} (${n.job_title})`,
          from: n.stage,
          to: stage,
          ok: false,
          note: `This job has no stage called "${stage}"`,
        });
        continue;
      }
      byJob.set(sid, [...(byJob.get(sid) ?? []), id]);
      items.push({
        label: `${n.full_name} (${n.job_title})`,
        from: n.stage,
        to: found!.name,
        ok: true,
      });
    }
    const steps: PlanStep[] = [...byJob].map(([stage_id, list]) =>
      list.length === 1
        ? { tool: "applications_move", args: { id: list[0], stage_id } }
        : { tool: "applications_bulk_move", args: { ids: list, stage_id } },
    );
    if (!steps.length)
      throw E.invalid(`I could not find those candidates with a stage called "${stage}"`);
    // the dry run shows blockers (for example a scorecard is needed first)
    for (const s of steps) {
      const dry: any = await runTool(actor, s.tool, s.args, disabled, {
        dryRun: true,
        kind: "write",
      });
      const results: any[] = dry.results ?? [dry];
      for (const r of results) {
        if (r && r.ok === false) {
          const it = items.find(
            (i) => i.ok && names.get(r.id) && i.label.startsWith(names.get(r.id)!.full_name),
          );
          if (it) {
            it.ok = false;
            it.note = r.error ?? (r.blockers ?? []).join("; ") ?? "Blocked";
          }
        }
      }
    }
    const okCount = items.filter((i) => i.ok).length;
    return {
      title: `Move ${okCount} ${okCount === 1 ? "candidate" : "candidates"} to ${items.find((i) => i.ok)?.to ?? stage}`,
      steps,
      items,
      effects: [...effects, "Candidates are not messaged by this move."],
      blocked: items.length - okCount,
    };
  }
  if (name === "rediscovery_add_to_job") {
    const job_id = z.string().uuid().parse(a.job_id);
    const candidate_ids = idList.parse(a.candidate_ids);
    const dry: any = await runTool(actor, name, { job_id, candidate_ids }, disabled, {
      dryRun: true,
      kind: "write",
    });
    const items: CardItem[] = (dry.results ?? []).map((r: any) => ({
      label: r.name ?? "A candidate",
      to: dry.job?.title,
      ok: !!r.ok,
      note: r.reason,
    }));
    const ok = items.filter((i) => i.ok).length;
    return {
      title: `Add ${ok} past ${ok === 1 ? "candidate" : "candidates"} to ${dry.job?.title ?? "the job"}`,
      steps: [
        {
          tool: name,
          args: {
            job_id,
            candidate_ids: (dry.results ?? [])
              .filter((r: any) => r.ok)
              .map((r: any) => r.candidate_id),
          },
        },
      ],
      items,
      effects: [...effects, 'Each gets the source "Rediscovery" and starts in the first stage.'],
      blocked: items.length - ok,
    };
  }
  if (name === "applications_create") {
    const args = z.object({ candidate_id: z.string().uuid(), job_id: z.string().uuid() }).parse(a);
    const [raw] = await actor.db.execute<{ full_name: string; title: string }>(sql`
      select c.full_name, j.title from candidates c, jobs j
      where c.id = ${args.candidate_id} and j.id = ${args.job_id} and c.workspace_id = ${actor.workspaceId} and j.workspace_id = ${actor.workspaceId}
        ${candidateScope(actor, "c") ? sql`and ${candidateScope(actor, "c")}` : sql``}`);
    if (!raw) throw E.notFound("I could not find that candidate and job");
    const [row] = await maskIdentityRows(
      actor.db,
      actor,
      [raw],
      () => ({ candidateId: args.candidate_id }),
      (r, alias) => ({ ...r, full_name: alias }),
    );
    await runTool(actor, name, args, disabled, { dryRun: true, kind: "write" });
    return {
      title: `Put ${row.full_name} into ${row.title}`,
      steps: [{ tool: name, args }],
      items: [{ label: row.full_name, to: row.title, ok: true }],
      effects: [...effects, "They start in the first stage of the job."],
      blocked: 0,
    };
  }
  if (name === "candidates_add_tag") {
    const args = z
      .object({ id: z.string().uuid(), tag: z.string().trim().min(1).max(40) })
      .parse(a);
    need(actor, "notes.write");
    const who = await candidateLabel(actor, args.id);
    await runTool(actor, name, args, disabled, { dryRun: true, kind: "write" });
    return {
      title: `Tag ${who} "${args.tag}"`,
      steps: [{ tool: name, args }],
      items: [{ label: who, to: `Tag "${args.tag}"`, ok: true }],
      effects,
      blocked: 0,
    };
  }
  if (name === "pools_add_member") {
    const args = z.object({ pool_id: z.string().uuid(), candidate_id: z.string().uuid() }).parse(a);
    need(actor, "pools.manage");
    const who = await candidateLabel(actor, args.candidate_id);
    const [pool] = await actor.db.execute<{ name: string }>(
      sql`select name from talent_pools where id = ${args.pool_id} and workspace_id = ${actor.workspaceId}`,
    );
    if (!pool) throw E.notFound("I could not find that talent pool");
    await runTool(actor, name, args, disabled, { dryRun: true, kind: "write" });
    return {
      title: `Add ${who} to the pool "${pool.name}"`,
      steps: [{ tool: name, args }],
      items: [{ label: who, to: pool.name, ok: true }],
      effects,
      blocked: 0,
    };
  }
  if (name === "tasks_create") {
    const args = z
      .object({
        title: z.string().trim().min(2).max(200),
        candidate_id: z.string().uuid().optional(),
        due_at: z.string().datetime().optional(),
      })
      .parse(a);
    need(actor, "notes.write");
    const who = args.candidate_id ? await candidateLabel(actor, args.candidate_id) : null;
    await runTool(actor, name, args, disabled, { dryRun: true, kind: "write" });
    return {
      title: `Create task: ${args.title}${who ? ` for ${who}` : ""}`,
      steps: [{ tool: name, args }],
      items: [{ label: args.title, to: who, ok: true }],
      effects,
      blocked: 0,
    };
  }
  throw new ToolRefused(`The tool "${name}" cannot be used that way`);
}

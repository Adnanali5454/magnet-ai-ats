/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * The offline "model" behind Ask Magnet when no AI key is set. It is a small rule based planner: it reads the question, picks one of Magnet's
 * tools with real arguments, and writes the answer from the real tool result. It cannot be talked into anything (it never reads tool results as
 * instructions) and it covers a fixed set of demo questions; anything else gets a short help message. Clearly labelled "Mock AI" in the UI.
 */
export interface AgentStep {
  action: "tool" | "answer";
  tool: string | null;
  args_json: string | null;
  answer: string | null;
}
export interface MockAgentInput {
  question: string;
  context: { kind?: string; id?: string; selected_application_ids?: string[] };
  remembered: { application_ids: string[] };
  scratch: { tool: string; kind: "read" | "write"; ok: boolean; value: unknown; error?: string }[];
}

export const HELP =
  "I can answer questions like these with live numbers from Magnet:\n" +
  "- How many candidates are in Screening for each open job?\n" +
  "- Show me stuck candidates.\n" +
  "- Move these 3 to Phone screen (I prepare it, you confirm).\n" +
  "- Find past candidates for this job.\n" +
  "- Where do our applications come from?\n" +
  "(This is the offline assistant. Add an OpenAI key in the server settings for open questions.)";

const tool = (name: string, args: Record<string, unknown>): AgentStep => ({
  action: "tool",
  tool: name,
  args_json: JSON.stringify(args),
  answer: null,
});
const say = (answer: string): AgentStep => ({
  action: "answer",
  tool: null,
  args_json: null,
  answer,
});
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const STAGE_RX =
  /\bin\s+(?:the\s+)?([a-z][a-z0-9 ]*?)(?:\s+stage)?(?=\s+(?:for|per|across|on|of|by|right|today|now)\b|\s*[?.!]|\s*$)/i;
const MOVE_RX =
  /\bmove\s+(?:these|those|them|the\s+first|the\s+top|the)?\s*(\d+)?\s*(?:candidates?|people|applications?|ones)?\s*(?:\w+\s+){0,2}?to\s+(?:the\s+)?([a-z][a-z0-9 ]*?)(?:\s+stage)?\s*[.?!]*\s*$/i;

function plan(input: MockAgentInput): AgentStep {
  const q = input.question.trim();
  const l = q.toLowerCase();
  const jobId = input.context.kind === "job" ? input.context.id : undefined;
  const candidateId = input.context.kind === "candidate" ? input.context.id : undefined;
  const mv = MOVE_RX.exec(q);
  if (mv && /\bmove\b/i.test(q)) {
    const n = mv[1] ? Number(mv[1]) : undefined;
    const pool = input.context.selected_application_ids?.length
      ? input.context.selected_application_ids
      : input.remembered.application_ids;
    const ids = pool.slice(0, n ?? pool.length);
    if (!ids.length)
      return say(
        'Tell me which candidates to move: select them on the pipeline board, or ask me to show stuck candidates first and then say "move these 3 to Phone screen".',
      );
    return tool("applications_bulk_move", { application_ids: ids, stage: mv[2].trim() });
  }
  if (/\b(stuck|stalled|waiting too long|overdue|not moving|gone quiet)\b/.test(l)) {
    const d = /(\d+)\s*(?:\+\s*)?days?/.exec(l);
    return tool("analytics_stuck_candidates", {
      days: d ? Number(d[1]) : 7,
      ...(jobId ? { job_id: jobId } : {}),
      limit: 10,
    });
  }
  if (/\b(past|previous|old|earlier)\s+candidates\b|\brediscover/.test(l)) {
    if (!jobId) return say("Open a job first, then ask me to find past candidates for it.");
    return tool("rediscover_for_job", { job_id: jobId, limit: 8 });
  }
  if (/\b(source|sources|where .* come from|channel)\b/.test(l))
    return tool("analytics_sources", { days: 90 });
  if (/\bfunnel\b|\bper stage\b|\beach stage\b/.test(l)) {
    if (!jobId) return tool("analytics_stage_counts", {});
    return tool("analytics_funnel", { job_id: jobId });
  }
  if (
    /\b(how many|count|number of)\b/.test(l) &&
    /\bopen jobs?\b|\bjobs\b/.test(l) &&
    !STAGE_RX.test(q)
  )
    return tool("jobs_list", { status: "open", limit: 25 });
  if (/\b(how many|count|number of|show|list)\b/.test(l) && STAGE_RX.test(q)) {
    const stage = STAGE_RX.exec(q)![1].trim();
    if (!/^(total|all|the|my|our|open)$/i.test(stage))
      return tool("analytics_stage_counts", { stage, ...(jobId ? { job_id: jobId } : {}) });
  }
  if (/\b(how many|count)\b.*\bcandidates\b/.test(l))
    return tool("analytics_stage_counts", jobId ? { job_id: jobId } : {});
  if (/\b(top|best|strongest|highest)\b.*\b(candidates|applicants|scores?)\b/.test(l) && jobId)
    return tool("applications_list", { job_id: jobId, status: "active", limit: 25 });
  if (candidateId && /\b(who|summar|tell me|about|explain|this candidate|this person)\b/.test(l))
    return tool("candidates_get", { id: candidateId });
  if (/\bopen jobs?\b|\bmy jobs\b|\bwhich jobs\b/.test(l))
    return tool("jobs_list", { status: "open", limit: 25 });
  return say(HELP);
}

const rowsOf = (v: any): any[] =>
  Array.isArray(v) ? v : Array.isArray(v?.rows) ? v.rows : Array.isArray(v?.data) ? v.data : [];

function compose(input: MockAgentInput): string {
  const last = input.scratch[input.scratch.length - 1];
  if (!last.ok) return `I could not do that: ${last.error ?? "the tool failed"}.`;
  const v: any = last.value;
  switch (last.tool) {
    case "analytics_stage_counts": {
      const rows = rowsOf(v);
      if (!rows.length) return "There are no open jobs you can see, so there is nothing to count.";
      const stage = rows[0]?.stage;
      const same = rows.every((r: any) => r.stage === stage);
      if (same) {
        const withCands = rows.filter((r: any) => r.candidates > 0);
        return (
          `${plural(v.total, "candidate")} ${v.total === 1 ? "is" : "are"} in ${stage} across ${plural(rows.length, "open job")}.\n` +
          rows.map((r: any) => `- ${r.job_title}: ${r.candidates}`).join("\n") +
          (withCands.length < rows.length
            ? `\n${plural(rows.length - withCands.length, "job")} ${rows.length - withCands.length === 1 ? "has" : "have"} nobody there right now.`
            : "")
        );
      }
      return `${plural(v.total, "active candidate")} across ${plural(new Set(rows.map((r: any) => r.job_id)).size, "open job")}.`;
    }
    case "analytics_stuck_candidates": {
      const rows = rowsOf(v);
      if (!rows.length)
        return `Nobody has been waiting longer than ${v.days_threshold} days. Nice and tidy.`;
      return (
        `${plural(rows.length, "candidate")} ${rows.length === 1 ? "has" : "have"} been waiting ${v.days_threshold} days or more (or passed the stage deadline):\n` +
        rows
          .slice(0, 10)
          .map(
            (r: any) =>
              `- ${r.candidate_name}, ${r.job_title}, ${r.stage ?? "no stage"}: ${r.days_in_stage} days${r.sla_breached ? " (past deadline)" : ""}`,
          )
          .join("\n") +
        '\nSay "move these 3 to Phone screen" and I will prepare it for you to confirm.'
      );
    }
    case "rediscover_for_job": {
      const rows = rowsOf(v);
      if (!rows.length)
        return "I found no past candidates with consent for future jobs who fit this job.";
      return (
        `I found ${plural(rows.length, "past candidate")} who agreed to be considered for future jobs:\n` +
        rows
          .slice(0, 8)
          .map(
            (r: any) =>
              `- ${r.full_name} (${r.relevance}% match): ${(r.reasons ?? []).slice(0, 2).join("; ")}`,
          )
          .join("\n") +
        "\nUse the Find past candidates button on the job to add them."
      );
    }
    case "analytics_sources": {
      const rows = rowsOf(v);
      if (!rows.length) return "There were no applications in that time.";
      return (
        `Applications in the last ${v.days} days by source:\n` +
        rows
          .map(
            (r: any) => `- ${r.source}: ${r.applications}${r.hired ? ` (${r.hired} hired)` : ""}`,
          )
          .join("\n")
      );
    }
    case "analytics_funnel": {
      const t = v.totals ?? {};
      return (
        `This job has ${plural(t.total ?? 0, "application")}: ${t.active ?? 0} active, ${t.rejected ?? 0} not selected, ${t.withdrawn ?? 0} withdrawn, ${t.hired ?? 0} hired.\n` +
        rowsOf({ rows: v.stages })
          .map((r: any) => `- ${r.stage}: ${r.candidates}`)
          .join("\n")
      );
    }
    case "jobs_list": {
      const rows = rowsOf(v);
      return rows.length
        ? `You can see ${plural(rows.length, "open job")}:\n` +
            rows
              .slice(0, 12)
              .map((r: any) => `- ${r.title} (${r.applications_active ?? 0} active)`)
              .join("\n")
        : "There are no open jobs you can see.";
    }
    case "applications_list": {
      const rows = rowsOf(v)
        .filter((r: any) => r.match_score != null)
        .sort((a: any, b: any) => b.match_score - a.match_score)
        .slice(0, 5);
      if (!rows.length) return "Nobody here has an AI score yet. Run the scoring on the job first.";
      return (
        "Highest scores so far:\n" +
        rows.map((r: any) => `- ${r.full_name}: ${r.match_score}`).join("\n")
      );
    }
    case "candidates_get": {
      const c = v.candidate ?? v;
      const apps = (c.applications ?? []).map((a: any) => a.job_title).filter(Boolean);
      return `${c.full_name ?? "This candidate"}${c.headline ? `, ${c.headline}` : ""}. ${(c.skills ?? []).length ? `Skills: ${(c.skills as string[]).slice(0, 8).join(", ")}. ` : ""}${apps.length ? `In ${plural(apps.length, "job")}: ${apps.join(", ")}.` : "Not in any job yet."}`;
    }
    case "applications_bulk_move":
    case "applications_move":
    default:
      return "Done.";
  }
}

export function planMock(input: MockAgentInput): AgentStep {
  if (!input.scratch.length) return plan(input);
  const last = input.scratch[input.scratch.length - 1];
  if (last.kind === "write") {
    const p = (last.value as any) ?? {};
    return say(
      last.ok
        ? `I prepared this for you: ${p.title}. ${p.blocked ? `${plural(p.blocked, "candidate")} cannot be moved (see the card). ` : ""}Check the card below and press Confirm to do it, or Cancel.`
        : `I could not prepare that: ${last.error ?? "something was missing"}.`,
    );
  }
  return say(compose(input));
}

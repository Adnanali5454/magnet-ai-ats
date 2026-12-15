/** Trigger catalogue (plan 7.12): which event starts which trigger type, how the trigger config filters it, and who the run is about. */
import { evalConditions, getPath } from "./context";
import type { Cond, TriggerType } from "./graph";

export interface TriggerDef {
  type: TriggerType;
  label: string;
  description: string;
  /** the event name that starts it; null for time based triggers */
  event: string | null;
  /** fields the picker offers in the mapper for this trigger */
  fields: string[];
  match(config: Record<string, unknown>, payload: Record<string, unknown>): boolean;
}

const eqs = (a: unknown, b: unknown) =>
  String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();
const has = (v: unknown) => v !== undefined && v !== null && v !== "";

export const TRIGGERS: readonly TriggerDef[] = [
  {
    type: "application_created",
    label: "Application created",
    description: "A new application arrives, optionally for one job or source.",
    event: "application.created",
    fields: ["application_id", "candidate_id", "job_id", "stage", "source", "campaign"],
    match: (c, p) =>
      (!has(c.jobId) || eqs(p.job_id, c.jobId)) && (!has(c.source) || eqs(p.source, c.source)),
  },
  {
    type: "stage_changed",
    label: "Stage changed",
    description: "An application moves to a stage (optionally from a stage, or for one job).",
    event: "application.stage_changed",
    fields: ["application_id", "candidate_id", "job_id", "from", "to"],
    match: (c, p) =>
      (!has(c.to) || eqs(p.to, c.to)) &&
      (!has(c.from) || eqs(p.from, c.from)) &&
      (!has(c.jobId) || eqs(p.job_id, c.jobId)),
  },
  {
    type: "score_threshold",
    label: "Score above or below",
    description: "A match score is computed and is above or below a number.",
    event: "application.scored",
    fields: ["application_id", "candidate_id", "job_id", "score", "knockout"],
    match: (c, p) => {
      const s = Number(p.score);
      const v = Number(c.value);
      if (!Number.isFinite(s) || !Number.isFinite(v)) return false;
      const ok = c.op === "below" ? s < v : s >= v;
      return ok && (!has(c.jobId) || eqs(p.job_id, c.jobId));
    },
  },
  {
    type: "form_submitted",
    label: "Form submitted",
    description: "Someone submits a Magnet Form (optionally one form).",
    event: "form.submitted",
    fields: [
      "form_id",
      "response_id",
      "candidate_id",
      "application_id",
      "source",
      "score",
      "ending",
    ],
    match: (c, p) => !has(c.formId) || eqs(p.form_id, c.formId),
  },
  {
    type: "interview_done",
    label: "Interview done",
    description: "An interview is marked completed.",
    event: "interview.completed",
    fields: ["interview_id", "application_id", "candidate_id", "job_id", "type", "round"],
    match: (c, p) =>
      (!has(c.type) || eqs(p.type, c.type)) &&
      (!has(c.round) || Number(p.round) === Number(c.round)),
  },
  {
    type: "offer_signed",
    label: "Offer signed",
    description: "A candidate signs their offer.",
    event: "offer.signed",
    fields: ["offer_id", "application_id", "candidate_id", "job_id"],
    match: () => true,
  },
  {
    type: "no_reply",
    label: "No reply in N hours",
    description:
      "A message was sent and the person has not answered in the number of hours you set.",
    event: "automation.no_reply",
    fields: ["candidate_id", "channel", "hours", "workflow_id"],
    match: (c, p) => !has(p.workflow_id) || eqs(p.workflow_id, c.__workflowId),
  },
  {
    type: "schedule",
    label: "On a schedule",
    description: "Runs on a cron schedule (for example every weekday at 9:00).",
    event: null,
    fields: ["fired_at"],
    match: () => false,
  },
  {
    type: "inbound_webhook",
    label: "Inbound webhook",
    description: "A system posts to one of Magnet's inbound webhook addresses.",
    event: "inbound.webhook",
    fields: ["source_id", "source_name", "fields"],
    match: (c, p) => !has(c.sourceId) || eqs(p.source_id, c.sourceId),
  },
  {
    type: "composio_trigger",
    label: "Composio trigger",
    description: "A Composio trigger (from any of its apps) fires.",
    event: "composio.trigger",
    fields: ["slug", "payload"],
    match: (c, p) => !has(c.slug) || eqs(p.slug, c.slug),
  },
  {
    type: "event",
    label: "Any Magnet event",
    description:
      "Any event from the catalogue (lead received, message received, no show, offer sent, ...) with optional filters.",
    event: "*",
    fields: [],
    match: (c, p) => {
      const filters = (Array.isArray(c.filters) ? c.filters : []) as Cond[];
      return !filters.length || evalConditions(filters, "all", { trigger: p, ...p });
    },
  },
];
export const triggerDef = (t: string) => TRIGGERS.find((x) => x.type === t);

/** Trigger types an event can start. The generic "event" trigger names its event in the config. */
export function triggerTypesFor(eventType: string): TriggerDef[] {
  return TRIGGERS.filter((t) => t.event === eventType || (t.type === "event" && t.event === "*"));
}

export function subjectOf(payload: Record<string, unknown>): {
  applicationId: string | null;
  candidateId: string | null;
} {
  const s = (k: string) =>
    typeof getPath(payload, k) === "string" ? (getPath(payload, k) as string) : null;
  const ids = (v: string | null) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : null);
  return { applicationId: ids(s("application_id")), candidateId: ids(s("candidate_id")) };
}

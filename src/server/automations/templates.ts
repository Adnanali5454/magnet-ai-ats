/**
 * The templates gallery (plan 7.12). Every template is an ordinary draft graph: a person reads it, fixes the CHOOSE_ placeholders and
 * publishes. None of them rejects, hires or sends an offer. Stage names follow the standard pipelines; change them to match your job.
 */
import type { GEdge, GNode, Graph, NodeType, WorkflowSettings } from "./graph";

export interface WorkflowTemplate {
  key: string;
  name: string;
  description: string;
  category: "Leads" | "Screening" | "Interviews" | "Offers" | "Digest" | "Safety";
  /** connectors a person should switch on first */
  needs: string[];
  settings?: Partial<WorkflowSettings>;
  graph: Graph;
}

let counter = 0;
function build(spec: {
  nodes: [string, NodeType, string, Record<string, unknown>][];
  edges: [string, string, string?][];
}): Graph {
  const nodes: GNode[] = spec.nodes.map(([id, type, label, data], i) => ({
    id,
    type,
    label,
    position: { x: 80 + (i % 2) * 40, y: 40 + i * 120 },
    data,
  }));
  const edges: GEdge[] = spec.edges.map(([source, target, handle]) => ({
    id: `e${++counter}`,
    source,
    target,
    ...(handle ? { handle } : {}),
  }));
  return { nodes, edges };
}
const act = (kind: string, rest: Record<string, unknown>) => ({
  kind,
  onError: "stop",
  retries: 2,
  ...rest,
});

export const TEMPLATES: readonly WorkflowTemplate[] = [
  {
    key: "meta_lead_booking",
    name: "Meta lead to booking link",
    description:
      "A Meta lead arrives: the candidate gets a link to pick an interview time, and a recruiter gets a task to check it the next day.",
    category: "Leads",
    needs: ["meta"],
    graph: build({
      nodes: [
        [
          "t",
          "trigger",
          "Meta lead received",
          {
            type: "event",
            config: {
              event: "lead.received",
              filters: [{ path: "channel", op: "eq", value: "meta" }],
            },
          },
        ],
        [
          "c",
          "condition",
          "Has an application?",
          { match: "all", conditions: [{ path: "trigger.application_id", op: "exists" }] },
        ],
        [
          "b",
          "action",
          "Send the booking link",
          act("send_booking_link", { interviewerIds: ["CHOOSE_INTERVIEWER"], type: "video" }),
        ],
        [
          "k",
          "action",
          "Check tomorrow",
          act("create_task", {
            title: "Check that {{candidate.name}} booked an interview",
            dueInHours: 24,
          }),
        ],
      ],
      edges: [
        ["t", "c"],
        ["c", "b", "true"],
        ["b", "k"],
      ],
    }),
  },
  {
    key: "linkedin_comment_apply",
    name: "LinkedIn comment: apply link and follow-up",
    description:
      "Someone comments on a LinkedIn post: they get the apply link by email, and a polite nudge two days later.",
    category: "Leads",
    needs: ["linkedin"],
    graph: build({
      nodes: [
        [
          "t",
          "trigger",
          "LinkedIn comment captured",
          {
            type: "event",
            config: {
              event: "lead.received",
              filters: [{ path: "channel", op: "eq", value: "linkedin" }],
            },
          },
        ],
        [
          "m",
          "map",
          "Set the link",
          { values: [{ key: "link", value: "https://careers.example.com/apply" }] },
        ],
        [
          "s1",
          "action",
          "Email the apply link",
          act("send_message", {
            channel: "email",
            templateKey: "apply_link",
            audience: { kind: "subject" },
          }),
        ],
        ["w", "wait", "Wait two days", { amount: 2, unit: "days", tz: "Asia/Kolkata" }],
        [
          "s2",
          "action",
          "Email a nudge",
          act("send_message", {
            channel: "email",
            templateKey: "nudge_48h",
            audience: { kind: "subject" },
          }),
        ],
      ],
      edges: [
        ["t", "m"],
        ["m", "s1"],
        ["s1", "w"],
        ["w", "s2"],
      ],
    }),
  },
  {
    key: "high_score_fast_track",
    name: "High score applicant: Teams ping and fast-track",
    description:
      "A match score of 85 or more pings the founders' Teams chat, moves the person to Screen and tells them good news.",
    category: "Screening",
    needs: ["microsoft_365"],
    graph: build({
      nodes: [
        [
          "t",
          "trigger",
          "Score is 85 or more",
          { type: "score_threshold", config: { op: "above", value: 85 } },
        ],
        [
          "p",
          "action",
          "Ping Teams",
          act("post_teams", {
            target: "group",
            title: "Strong applicant",
            text: "{{candidate.name}} scored {{trigger.score}} for {{job.title}}.",
          }),
        ],
        ["m", "action", "Move to Screen", act("move_stage", { stage: "Screen" })],
        [
          "s",
          "action",
          "Tell the candidate",
          act("send_message", {
            channel: "email",
            templateKey: "fast_track",
            audience: { kind: "subject" },
          }),
        ],
      ],
      edges: [
        ["t", "p"],
        ["p", "m"],
        ["m", "s"],
      ],
    }),
  },
  {
    key: "no_reply_48h_sms",
    name: "No reply in 48 hours: SMS nudge",
    description:
      "Nobody answered a message for 48 hours: send one friendly SMS (only to people who agreed to texts).",
    category: "Leads",
    needs: ["msg91"],
    graph: build({
      nodes: [
        ["t", "trigger", "No reply for 48 hours", { type: "no_reply", config: { hours: 48 } }],
        [
          "s",
          "action",
          "Send the SMS",
          act("send_message", {
            channel: "sms",
            templateKey: "nudge_48h",
            audience: { kind: "subject" },
          }),
        ],
      ],
      edges: [["t", "s"]],
    }),
  },
  {
    key: "interview_done_followup",
    name: "Interview done: scorecard reminder",
    description:
      "An interview is marked done: a task asks the panel for scorecards, and the ops chat gets a note.",
    category: "Interviews",
    needs: [],
    graph: build({
      nodes: [
        ["t", "trigger", "Interview done", { type: "interview_done", config: {} }],
        [
          "s",
          "ai",
          "Summarise the profile",
          {
            mode: "summarise",
            prompt: "Three lines for the panel",
            labels: [],
            fields: [],
            input: "{{candidate.headline}} {{candidate.skills}}",
            saveAs: "brief",
          },
        ],
        [
          "k",
          "action",
          "Remind the panel",
          act("create_task", {
            title: "Submit your scorecard for {{candidate.name}}",
            dueInHours: 24,
          }),
        ],
        [
          "p",
          "action",
          "Tell the ops chat",
          act("post_teams", {
            target: "ops",
            title: "Interview done",
            text: "{{candidate.name}} finished a round for {{job.title}}. Scorecards are due in 24 hours.",
          }),
        ],
      ],
      edges: [
        ["t", "s"],
        ["s", "k"],
        ["k", "p"],
      ],
    }),
  },
  {
    key: "offer_signed_onboarding",
    name: "Offer signed: start onboarding",
    description:
      "A candidate signs: the team is told and a task is created for the HR hand-off, which a person starts with one click.",
    category: "Offers",
    needs: ["microsoft_365"],
    graph: build({
      nodes: [
        ["t", "trigger", "Offer signed", { type: "offer_signed", config: {} }],
        [
          "k",
          "action",
          "Task for the hand-off",
          act("create_task", {
            title: "Start the HRIS onboarding hand-off for {{candidate.name}}",
            dueInHours: 24,
          }),
        ],
        [
          "p",
          "action",
          "Tell the ops chat",
          act("post_teams", {
            target: "ops",
            title: "Offer signed",
            text: "{{candidate.name}} signed the offer for {{job.title}}.",
          }),
        ],
        [
          "s",
          "action",
          "Say thanks",
          act("send_message", {
            channel: "email",
            templateKey: "welcome_signed",
            audience: { kind: "subject" },
          }),
        ],
      ],
      edges: [
        ["t", "k"],
        ["k", "p"],
        ["p", "s"],
      ],
    }),
  },
  {
    key: "daily_digest_teams",
    name: "Daily 9:00 IST hiring digest",
    description:
      "Every weekday at 9:00 India time a short note goes to the founders' Teams chat with a link to the home page.",
    category: "Digest",
    needs: ["microsoft_365"],
    graph: build({
      nodes: [
        [
          "t",
          "trigger",
          "Weekdays at 9:00",
          { type: "schedule", config: { cron: "0 9 * * 1-5", tz: "Asia/Kolkata" } },
        ],
        [
          "p",
          "action",
          "Post to the founders' chat",
          act("post_teams", {
            target: "group",
            title: "Good morning",
            text: "Your hiring numbers for today are ready in Magnet.",
          }),
        ],
      ],
      edges: [["t", "p"]],
    }),
  },
  {
    key: "shortlist_approval_then_message",
    name: "Shortlisted: a person approves, then message",
    description:
      "Shows the human approval step: after a move to Screen a recruiter must approve before the candidate is messaged.",
    category: "Safety",
    needs: [],
    graph: build({
      nodes: [
        ["t", "trigger", "Moved to Screen", { type: "stage_changed", config: { to: "Screen" } }],
        [
          "a",
          "approval",
          "Recruiter checks",
          {
            title: "Send the candidate the booking template?",
            approverIds: [],
            expireHours: 48,
            onExpire: "stop",
          },
        ],
        [
          "s",
          "action",
          "Message the candidate",
          act("send_message", {
            channel: "email",
            templateKey: "thanks_received",
            audience: { kind: "subject" },
          }),
        ],
      ],
      edges: [
        ["t", "a"],
        ["a", "s", "approved"],
      ],
    }),
  },
];
export const templateByKey = (k: string) => TEMPLATES.find((t) => t.key === k);

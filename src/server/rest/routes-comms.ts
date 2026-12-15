/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Phase 6 part A resources: the Communication hub (inbox, templates, sequences, bulk sends, opt-outs, delivery, routing settings).
 * Thin: validation here, rules in src/server/comms. Docs: docs/COMMS.md, docs/mcp-tools/comms.md.
 * Anything that sends to people for the first time (switching on a sequence, confirming a bulk send, an AI draft, recording consent) needs the web session.
 */
import { z } from "zod";
import { created, dry, isSession, routeIn } from "./p4-kit";
import { SettingsInput, saveSettings, settingsView } from "../comms/settings";
import {
  ListThreadsQuery,
  SendInput,
  DraftInput,
  addNote,
  assignThread,
  discardDraft,
  draftReply,
  editDraft,
  getThread,
  listThreads,
  markRead,
  replyInThread,
  sendDraft,
  sendToCandidate,
  setThreadStatus,
  translateMessage,
} from "../comms/inbox";
import {
  RewriteRequest,
  SubmitInput,
  TemplateInput,
  TemplatePatch,
  TranslateRequest,
  approveTemplate,
  createTemplate,
  getTemplate,
  listTemplates,
  rejectTemplate,
  rewrite,
  submitTemplate,
  translate,
  updateTemplate,
} from "../comms/templates";
import {
  SequenceInput,
  SequencePatch,
  createSequence,
  enrolCandidate,
  listEnrollments,
  listSequences,
  setSequenceStatus,
  stopEnrollment,
  updateSequence,
} from "../comms/sequences";
import {
  BulkInput,
  cancelBulk,
  confirmBulk,
  createBulk,
  getBulk,
  listBulk,
  refreshPreview,
  sendBulkTest,
} from "../comms/bulk";
import {
  DeadQuery,
  OptInput,
  cancelMessage,
  candidateConsent,
  deliveryStats,
  listProblemMessages,
  optInCandidate,
  optOutCandidate,
  retryMessage,
  suppressionList,
  webhookAddresses,
} from "../comms/ops";
import { CHANNELS } from "../comms/common";

const r = routeIn("Communications");
const dr = (c: any) => ({ dryRun: !!c.body?.dry_run });

// ---- overview, routing settings, webhook addresses ------------------------------------------------------------------------------
r({
  method: "GET",
  path: "/comms/overview",
  operationId: "commsOverview",
  summary: "Delivery numbers for the last day, the queue and the dead letter count",
  scope: "read",
  query: z.object({ hours: z.coerce.number().int().min(1).max(720).default(24) }),
  handler: (a, c) => deliveryStats(a, c.query.hours),
});
r({
  method: "GET",
  path: "/comms/settings",
  operationId: "commsSettings",
  summary:
    "Failover order, quiet hours, rate caps, prices and the providers that can carry messages",
  scope: "read",
  handler: async (a) => {
    (await import("../ats/ctx")).need(a, "comms.view");
    return settingsView(a.db, a.workspaceId);
  },
});
r({
  method: "PUT",
  path: "/comms/settings",
  operationId: "saveCommsSettings",
  summary: "Change routing, quiet hours, rate caps or prices (Magnet Admin)",
  scope: "write",
  body: SettingsInput.and(dry),
  handler: (a, c) => {
    const { dry_run, ...i } = c.body;
    return saveSettings(a, i, { dryRun: dry_run });
  },
});
r({
  method: "GET",
  path: "/comms/webhook-addresses",
  operationId: "commsWebhookAddresses",
  summary: "The address to give each provider for delivery status and replies (Magnet Admin)",
  scope: "read",
  handler: async (a) => webhookAddresses(a),
});

// ---- inbox ------------------------------------------------------------------------------------------------------------------------
r({
  method: "GET",
  path: "/comms/threads",
  operationId: "listCommsThreads",
  summary: "Conversations, newest first. Names follow blind mode",
  scope: "read",
  query: ListThreadsQuery,
  handler: (a, c) => listThreads(a, c.query),
});
r({
  method: "GET",
  path: "/comms/threads/{id}",
  operationId: "getCommsThread",
  summary: "One conversation with messages, delivery status, notes and the person's consent",
  scope: "read",
  handler: (a, c) => getThread(a, c.params.id),
});
r({
  method: "POST",
  path: "/comms/threads/{id}/read",
  operationId: "markCommsThreadRead",
  summary: "Mark a conversation as read",
  scope: "write",
  handler: (a, c) => markRead(a, c.params.id),
});
r({
  method: "POST",
  path: "/comms/threads/{id}/assign",
  operationId: "assignCommsThread",
  summary: "Assign a conversation to a person (or null to unassign)",
  scope: "write",
  body: z.object({ user_id: z.string().uuid().nullable() }).and(dry),
  handler: (a, c) => assignThread(a, c.params.id, c.body.user_id, dr(c)),
});
r({
  method: "POST",
  path: "/comms/threads/{id}/status",
  operationId: "setCommsThreadStatus",
  summary: "Set a conversation open, pending or closed",
  scope: "write",
  body: z.object({ status: z.enum(["open", "pending", "closed"]) }).and(dry),
  handler: (a, c) => setThreadStatus(a, c.params.id, c.body.status, dr(c)),
});
r({
  method: "POST",
  path: "/comms/threads/{id}/notes",
  operationId: "addCommsNote",
  summary: "Add an internal note to a conversation (the candidate never sees it)",
  scope: "write",
  body: z.object({ body: z.string().min(1).max(4000) }).and(dry),
  handler: async (a, c) => {
    const out = await addNote(a, c.params.id, c.body.body, dr(c));
    return c.body.dry_run ? out : created(out);
  },
});
r({
  method: "POST",
  path: "/comms/threads/{id}/reply",
  operationId: "replyCommsThread",
  summary:
    "Send a reply as a person. Needs confirm true; opt-outs are always applied. dry_run shows what would be sent",
  scope: "write",
  body: SendInput.and(dry),
  handler: async (a, c) => {
    const { dry_run, ...i } = c.body;
    const out = await replyInThread(a, c.params.id, i, {
      dryRun: dry_run,
      viaSession: isSession(c),
    });
    return dry_run ? out : created(out);
  },
});
r({
  method: "POST",
  path: "/comms/threads/{id}/draft",
  operationId: "draftCommsReply",
  summary: "Ask AI for a reply draft. Nothing is sent; a person reads and sends it",
  scope: "write",
  body: DraftInput.and(dry),
  handler: async (a, c) => {
    const { dry_run, ...i } = c.body;
    const out = await draftReply(a, c.params.id, i, { dryRun: dry_run });
    return dry_run ? out : created(out);
  },
});
r({
  method: "POST",
  path: "/comms/messages/send",
  operationId: "sendCommsMessage",
  summary:
    "Send a message to a candidate as a person. Needs confirm true; opt-outs are always applied",
  scope: "write",
  body: SendInput.and(
    z.object({
      candidate_id: z.string().uuid(),
      channel: z.enum(CHANNELS),
      application_id: z.string().uuid().optional(),
    }),
  ).and(dry),
  handler: async (a, c) => {
    const { dry_run, candidate_id, channel, application_id, ...i } = c.body;
    const out = await sendToCandidate(
      a,
      { candidateId: candidate_id, channel, applicationId: application_id },
      i,
      { dryRun: dry_run, viaSession: isSession(c) },
    );
    return dry_run ? out : created(out);
  },
});
r({
  method: "POST",
  path: "/comms/messages/{id}/translate",
  operationId: "translateCommsMessage",
  summary: "Translate a message for the reader (stored beside the original)",
  scope: "write",
  body: z.object({ target: z.string().min(2).max(12) }).and(dry),
  handler: (a, c) => translateMessage(a, c.params.id, c.body.target, dr(c)),
});
r({
  method: "POST",
  path: "/comms/messages/{id}/retry",
  operationId: "retryCommsMessage",
  summary: "Put a failed or dead message back on the queue",
  scope: "write",
  body: dry.default({ dry_run: false }),
  handler: (a, c) => retryMessage(a, c.params.id, dr(c)),
});
r({
  method: "POST",
  path: "/comms/messages/{id}/cancel",
  operationId: "cancelCommsMessage",
  summary: "Cancel a queued message",
  scope: "write",
  body: dry.default({ dry_run: false }),
  handler: (a, c) => cancelMessage(a, c.params.id, dr(c)),
});
r({
  method: "GET",
  path: "/comms/problems",
  operationId: "listCommsProblems",
  summary: "Dead letter and failed messages with every delivery event (no message text)",
  scope: "read",
  query: DeadQuery,
  handler: (a, c) => listProblemMessages(a, c.query),
});
r({
  method: "PATCH",
  path: "/comms/drafts/{id}",
  operationId: "editCommsDraft",
  summary: "Change the text of a draft",
  scope: "write",
  body: z
    .object({
      body: z.string().max(4000).optional(),
      subject: z.string().max(300).nullable().optional(),
    })
    .and(dry),
  handler: (a, c) => {
    const { dry_run, ...p } = c.body;
    return editDraft(a, c.params.id, p, { dryRun: dry_run });
  },
});
r({
  method: "POST",
  path: "/comms/drafts/{id}/discard",
  operationId: "discardCommsDraft",
  summary: "Throw a draft away",
  scope: "write",
  body: dry.default({ dry_run: false }),
  handler: (a, c) => discardDraft(a, c.params.id, dr(c)),
});
r({
  method: "POST",
  path: "/comms/drafts/{id}/send",
  operationId: "sendCommsDraft",
  summary: "Send a draft. An AI draft can only be sent from the Magnet app by a person",
  scope: "write",
  body: z
    .object({
      confirm: z.boolean().default(false),
      body: z.string().max(4000).optional(),
      subject: z.string().max(300).optional(),
    })
    .and(dry),
  handler: (a, c) => {
    const { dry_run, ...i } = c.body;
    return sendDraft(a, c.params.id, i, { dryRun: dry_run, viaSession: isSession(c) });
  },
});

// ---- templates --------------------------------------------------------------------------------------------------------------------
r({
  method: "GET",
  path: "/comms/templates",
  operationId: "listCommsTemplates",
  summary: "Message templates",
  scope: "read",
  query: z.object({
    channel: z.enum(CHANNELS).optional(),
    status: z.string().max(20).optional(),
    language: z.string().max(12).optional(),
    search: z.string().max(80).optional(),
  }),
  handler: (a, c) => listTemplates(a, c.query),
});
r({
  method: "POST",
  path: "/comms/templates",
  operationId: "createCommsTemplate",
  summary: "Create a template (starts as a draft)",
  scope: "write",
  body: TemplateInput.and(dry),
  handler: async (a, c) => {
    const { dry_run, ...i } = c.body;
    const out = await createTemplate(a, i as any, { dryRun: dry_run });
    return dry_run ? out : created(out);
  },
});
r({
  method: "POST",
  path: "/comms/templates/rewrite",
  operationId: "rewriteCommsTemplate",
  summary: "AI rewrite suggestion for tone, length or language. Nothing is saved",
  scope: "write",
  body: RewriteRequest,
  handler: (a, c) => rewrite(a, c.body as any),
});
r({
  method: "POST",
  path: "/comms/translate",
  operationId: "translateCommsText",
  summary: "Translate a text with AI",
  scope: "write",
  body: TranslateRequest,
  handler: (a, c) => translate(a, c.body),
});
r({
  method: "GET",
  path: "/comms/templates/{id}",
  operationId: "getCommsTemplate",
  summary: "One template",
  scope: "read",
  handler: (a, c) => getTemplate(a, c.params.id),
});
r({
  method: "PATCH",
  path: "/comms/templates/{id}",
  operationId: "updateCommsTemplate",
  summary: "Change a template. Changing the text of an approved template sends it back to draft",
  scope: "write",
  body: TemplatePatch.and(dry),
  handler: (a, c) => {
    const { dry_run, ...p } = c.body;
    return updateTemplate(a, c.params.id, p as any, { dryRun: dry_run });
  },
});
r({
  method: "POST",
  path: "/comms/templates/{id}/submit",
  operationId: "submitCommsTemplate",
  summary:
    "Submit a template for approval (WhatsApp and SMS templates carry the provider's template id)",
  scope: "write",
  body: SubmitInput.and(dry),
  handler: (a, c) => {
    const { dry_run, ...i } = c.body;
    return submitTemplate(a, c.params.id, i, { dryRun: dry_run });
  },
});
r({
  method: "POST",
  path: "/comms/templates/{id}/approve",
  operationId: "approveCommsTemplate",
  summary:
    "Approve a submitted template. Only an approved template can be used by sequences and bulk sends",
  scope: "write",
  body: dry.default({ dry_run: false }),
  handler: (a, c) => approveTemplate(a, c.params.id, dr(c)),
});
r({
  method: "POST",
  path: "/comms/templates/{id}/reject",
  operationId: "rejectCommsTemplate",
  summary: "Reject a template with a reason",
  scope: "write",
  body: z.object({ reason: z.string().min(2).max(300) }).and(dry),
  handler: (a, c) => rejectTemplate(a, c.params.id, c.body.reason, dr(c)),
});

// ---- sequences --------------------------------------------------------------------------------------------------------------------
r({
  method: "GET",
  path: "/comms/sequences",
  operationId: "listCommsSequences",
  summary: "Sequences with enrolment counts",
  scope: "read",
  handler: (a) => listSequences(a),
});
r({
  method: "POST",
  path: "/comms/sequences",
  operationId: "createCommsSequence",
  summary: "Create a sequence (starts as a draft)",
  scope: "write",
  body: SequenceInput.and(dry),
  handler: async (a, c) => {
    const { dry_run, ...i } = c.body;
    const out = await createSequence(a, i as any, { dryRun: dry_run });
    return dry_run ? out : created(out);
  },
});
r({
  method: "PATCH",
  path: "/comms/sequences/{id}",
  operationId: "updateCommsSequence",
  summary: "Change a sequence that is not running",
  scope: "write",
  body: SequencePatch.and(dry),
  handler: (a, c) => {
    const { dry_run, ...p } = c.body;
    return updateSequence(a, c.params.id, p as any, { dryRun: dry_run });
  },
});
r({
  method: "POST",
  path: "/comms/sequences/{id}/status",
  operationId: "setCommsSequenceStatus",
  summary:
    "Switch a sequence on, pause it or archive it. Switching on needs a person in the Magnet app",
  scope: "write",
  body: z.object({ status: z.enum(["active", "paused", "archived"]) }).and(dry),
  handler: (a, c) =>
    setSequenceStatus(a, c.params.id, c.body.status, {
      dryRun: c.body.dry_run,
      viaSession: isSession(c),
    }),
});
r({
  method: "POST",
  path: "/comms/sequences/{id}/enrol",
  operationId: "enrolCommsSequence",
  summary: "Put a candidate into a running sequence",
  scope: "write",
  body: z
    .object({ candidate_id: z.string().uuid(), application_id: z.string().uuid().optional() })
    .and(dry),
  handler: (a, c) => {
    const { dry_run, ...p } = c.body;
    return enrolCandidate(a, c.params.id, p, { dryRun: dry_run });
  },
});
r({
  method: "GET",
  path: "/comms/sequences/{id}/enrollments",
  operationId: "listCommsEnrollments",
  summary: "Who is in a sequence and where",
  scope: "read",
  handler: (a, c) => listEnrollments(a, c.params.id),
});
r({
  method: "POST",
  path: "/comms/enrollments/{id}/stop",
  operationId: "stopCommsEnrollment",
  summary: "Take one person out of a sequence",
  scope: "write",
  body: dry.default({ dry_run: false }),
  handler: (a, c) => stopEnrollment(a, c.params.id, dr(c)),
});

// ---- bulk sends -------------------------------------------------------------------------------------------------------------------
r({
  method: "GET",
  path: "/comms/bulk",
  operationId: "listCommsBulk",
  summary: "Bulk sends",
  scope: "read",
  handler: (a) => listBulk(a),
});
r({
  method: "POST",
  path: "/comms/bulk",
  operationId: "createCommsBulk",
  summary:
    "Prepare a bulk send: audience preview, who is left out and why, and a cost estimate. Nothing is sent",
  scope: "write",
  body: BulkInput.and(dry),
  handler: async (a, c) => {
    const { dry_run, ...i } = c.body;
    const out = await createBulk(a, i as any, { dryRun: dry_run });
    return dry_run ? out : created(out);
  },
});
r({
  method: "GET",
  path: "/comms/bulk/{id}",
  operationId: "getCommsBulk",
  summary: "One bulk send with its progress",
  scope: "read",
  handler: (a, c) => getBulk(a, c.params.id),
});
r({
  method: "POST",
  path: "/comms/bulk/{id}/preview",
  operationId: "refreshCommsBulkPreview",
  summary: "Look at the audience again (it may have changed)",
  scope: "write",
  body: dry.default({ dry_run: false }),
  handler: (a, c) => refreshPreview(a, c.params.id),
});
r({
  method: "POST",
  path: "/comms/bulk/{id}/test",
  operationId: "testCommsBulk",
  summary: "Send the template to yourself (your email, or a number you give)",
  scope: "write",
  body: z.object({ to: z.string().max(30).optional() }).and(dry),
  handler: (a, c) => sendBulkTest(a, c.params.id, { to: c.body.to }, dr(c)),
});
r({
  method: "POST",
  path: "/comms/bulk/{id}/confirm",
  operationId: "confirmCommsBulk",
  summary:
    "Confirm a bulk send with the hash of the preview you looked at. Needs a person in the Magnet app",
  scope: "write",
  body: z
    .object({ preview_hash: z.string().min(16).max(100), confirm: z.boolean().default(false) })
    .and(dry),
  handler: (a, c) =>
    confirmBulk(
      a,
      c.params.id,
      { preview_hash: c.body.preview_hash, confirm: c.body.confirm },
      { dryRun: c.body.dry_run, viaSession: isSession(c) },
    ),
});
r({
  method: "POST",
  path: "/comms/bulk/{id}/cancel",
  operationId: "cancelCommsBulk",
  summary: "Cancel a bulk send: everything still queued is dropped",
  scope: "write",
  body: dry.default({ dry_run: false }),
  handler: (a, c) => cancelBulk(a, c.params.id, dr(c)),
});

// ---- opt-outs and consent --------------------------------------------------------------------------------------------------------
r({
  method: "GET",
  path: "/comms/consent/{candidate_id}",
  operationId: "getCommsConsent",
  summary: "Per channel opt-out and consent for a candidate, and the ledger",
  scope: "read",
  handler: (a, c) => candidateConsent(a, c.params.candidate_id),
});
r({
  method: "POST",
  path: "/comms/consent/{candidate_id}/opt-out",
  operationId: "commsOptOut",
  summary:
    "Record that a person asked us to stop (all channels, or one). Queued messages and sequences stop at once",
  scope: "write",
  body: OptInput.and(dry),
  handler: (a, c) => {
    const { dry_run, ...i } = c.body;
    return optOutCandidate(a, c.params.candidate_id, i, { dryRun: dry_run });
  },
});
r({
  method: "POST",
  path: "/comms/consent/{candidate_id}/opt-in",
  operationId: "commsOptIn",
  summary:
    "Record that a person agreed to messages again, with how they said so. Needs a person in the Magnet app",
  scope: "write",
  body: OptInput.and(dry),
  handler: (a, c) => {
    const { dry_run, ...i } = c.body;
    return optInCandidate(a, c.params.candidate_id, i, {
      dryRun: dry_run,
      viaSession: isSession(c),
    });
  },
});
r({
  method: "GET",
  path: "/comms/suppressions",
  operationId: "listCommsSuppressions",
  summary: "The suppression list: who nothing is sent to",
  scope: "read",
  handler: (a) => suppressionList(a),
});

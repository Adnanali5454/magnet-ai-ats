/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Phase 4 MCP tools: document checklist, employer verification, background checks, hiring settings, portal messages.
 * Docs: docs/mcp-tools/verification.md. Not available over MCP on purpose: recording the decision on a background check result (a person does).
 */
import { z } from "zod";
import { need } from "../../ats/ctx";
import { loadApplicationForOffer } from "../../offers/common";
import {
  cancelBackgroundCheck,
  listBackgroundChecks,
  orderBackgroundCheck,
  refreshBackgroundCheck,
} from "../../verification/background";
import {
  documentLink,
  listChecklists,
  reviewDocument,
  staffDocuments,
  staffRequestDocuments,
} from "../../verification/documents";
import {
  cancelVerification,
  createEmployerVerification,
  listEmployerVerifications,
  recordReply,
  remindVerification,
  sendDraftVerification,
} from "../../verification/employer";
import { verificationGate } from "../../verification/gate";
import { getHiringSettings, setHiringSettings } from "../../verification/hiring-settings";
import { staffSay, staffThread } from "../../portal/messages";
import { mcpGroup, uuid } from "./p4-kit";

const { read, write } = mcpGroup("verification");

read({
  name: "verification_gate",
  title: "Verification gate",
  description:
    "Is this application ready for its final offer? Lists what blocks it (documents, employer answers, background check).",
  shape: { application_id: uuid },
  run: async (a, x) => {
    need(a, "verification.view");
    const { a: app } = await loadApplicationForOffer(a, x.application_id);
    return verificationGate(a.db, app.id, app.jobId);
  },
});
read({
  name: "checklists_list",
  title: "Document checklists",
  description: "Which documents each kind of job asks for.",
  run: (a) => listChecklists(a),
});
read({
  name: "documents_list",
  title: "Candidate documents",
  description: "Documents requested from and uploaded by the candidate, with review state.",
  shape: { application_id: uuid },
  run: (a, x) => staffDocuments(a, x.application_id),
});
write({
  name: "documents_request",
  title: "Request documents",
  description:
    "Asks the candidate for the documents on the job's checklist (stage pre_offer, pre_joining or all).",
  shape: {
    application_id: uuid,
    stage: z.enum(["pre_offer", "pre_joining", "all"]).default("all"),
  },
  run: (a, x, dryRun) => staffRequestDocuments(a, x.application_id, { stage: x.stage }, { dryRun }),
});
write({
  name: "documents_review",
  title: "Accept or send back a document",
  description: "Accepts an uploaded document or sends it back with a note for the candidate.",
  shape: {
    document_id: uuid,
    decision: z.enum(["accept", "reject"]),
    note: z.string().max(300).optional(),
  },
  run: (a, x, dryRun) => reviewDocument(a, x.document_id, x.decision, x.note, { dryRun }),
});
read({
  name: "documents_link",
  title: "Link to a document",
  description: "A 5 minute link to the uploaded file. Every use is audited.",
  shape: { document_id: uuid },
  run: (a, x) => documentLink(a, x.document_id),
});

read({
  name: "employer_verifications_list",
  title: "Employer checks",
  description:
    "Employer verification requests of an application: status, reminders, answer and items to verify.",
  shape: { application_id: uuid },
  run: (a, x) => listEmployerVerifications(a, x.application_id),
});
write({
  name: "employer_verification_create",
  title: "Email a past employer",
  description:
    "Emails a past employer's HR a secure reply form. Needs the candidate's consent on file. `claim` is what the candidate said: {title, from, to} (yyyy-mm). send=false saves a draft.",
  shape: {
    application_id: uuid,
    employer_name: z.string().min(2).max(120),
    contact_name: z.string().max(120).optional(),
    contact_email: z.string().email().max(200),
    claim: z
      .object({
        title: z.string().max(120).optional(),
        from: z.string().optional(),
        to: z.string().optional(),
      })
      .default({}),
    send: z.boolean().default(true),
  },
  run: (a, x, dryRun) => {
    const { application_id, ...rest } = x;
    return createEmployerVerification(a, application_id, rest as any, { dryRun });
  },
});
write({
  name: "employer_verification_send",
  title: "Send a draft employer check",
  description: "Sends a saved draft.",
  shape: { verification_id: uuid },
  run: (a, x, dryRun) => sendDraftVerification(a, x.verification_id, { dryRun }),
});
write({
  name: "employer_verification_remind",
  title: "Chase an employer",
  description: "Sends a reminder with a fresh link (the old link stops working).",
  shape: { verification_id: uuid },
  run: (a, x, dryRun) => remindVerification(a, x.verification_id, { dryRun }),
});
write({
  name: "employer_verification_cancel",
  title: "Cancel an employer check",
  description: "Cancels the check; the employer's link stops working.",
  shape: { verification_id: uuid },
  run: (a, x, dryRun) => cancelVerification(a, x.verification_id, { dryRun }),
});
write({
  name: "employer_verification_record_reply",
  title: "Record an employer answer",
  description:
    "Writes down an answer that came by email or phone. Differences from the claim are listed as items to verify, never as a verdict.",
  shape: {
    verification_id: uuid,
    via: z.enum(["email", "phone"]),
    confirms: z.enum(["yes", "partly", "no"]),
    title: z.string().max(120).optional(),
    from: z.string().optional(),
    to: z.string().optional(),
    reason_for_leaving: z.string().max(500).optional(),
    rehire: z.enum(["yes", "no", "unsure", "prefer_not_to_say"]).optional(),
    note: z.string().max(1500).optional(),
  },
  run: (a, x, dryRun) => {
    const { verification_id, via, ...reply } = x;
    return recordReply(a, verification_id, reply as any, via, { dryRun });
  },
});

read({
  name: "background_checks_list",
  title: "Background checks",
  description:
    "Background checks of an application and which vendor is switched on. Per check lines only for Magnet Admin, Recruiter and Coordinator.",
  shape: { application_id: uuid },
  run: (a, x) => listBackgroundChecks(a, x.application_id),
});
write({
  name: "background_check_order",
  title: "Order a background check",
  description:
    "Orders a check from the vendor switched on in Integrations. Needs the candidate's agreement (portal tick or consent_recorded_by_staff=true when you hold their written agreement).",
  shape: {
    application_id: uuid,
    package: z.string().max(40).default("standard"),
    consent_recorded_by_staff: z.boolean().default(false),
  },
  run: (a, x, dryRun) =>
    orderBackgroundCheck(
      a,
      x.application_id,
      { package: x.package, consent_recorded_by_staff: x.consent_recorded_by_staff },
      { dryRun },
    ),
});
write({
  name: "background_check_refresh",
  title: "Refresh a background check",
  description: "Asks the vendor for the latest status.",
  shape: { check_id: uuid },
  run: async (a, x, dryRun) =>
    dryRun
      ? { dry_run: true, would: "Ask the vendor for the status" }
      : refreshBackgroundCheck(a, x.check_id),
});
write({
  name: "background_check_cancel",
  title: "Cancel a background check",
  description: "Cancels a running check.",
  shape: { check_id: uuid },
  run: (a, x, dryRun) => cancelBackgroundCheck(a, x.check_id, { dryRun }),
});

read({
  name: "hiring_settings_get",
  title: "Job hiring settings",
  description:
    "Does verification gate the final offer for this job, which checklist and letter template it uses.",
  shape: { job_id: uuid },
  run: (a, x) => getHiringSettings(a, x.job_id),
});
write({
  name: "hiring_settings_set",
  title: "Change job hiring settings",
  description:
    "Switches the verification gate, background check requirement, checklist or letter template of a job.",
  shape: {
    job_id: uuid,
    verification_required: z.boolean().optional(),
    require_background_check: z.boolean().optional(),
    checklist_template_id: uuid.nullable().optional(),
    offer_template_id: uuid.nullable().optional(),
  },
  run: (a, x, dryRun) => {
    const { job_id, ...rest } = x;
    return setHiringSettings(a, job_id, rest, { dryRun });
  },
});

read({
  name: "portal_messages_list",
  title: "Candidate portal messages",
  description:
    "The message thread with the candidate in their portal. Opening it marks their messages read.",
  shape: { application_id: uuid },
  run: (a, x) => staffThread(a, x.application_id),
});
write({
  name: "portal_message_send",
  title: "Message a candidate in the portal",
  description:
    "Writes to the candidate in their portal and emails a nudge. Never put pay or private details in the message.",
  shape: { application_id: uuid, body: z.string().min(1).max(4000) },
  run: (a, x, dryRun) => staffSay(a, x.application_id, { body: x.body }, { dryRun }),
});

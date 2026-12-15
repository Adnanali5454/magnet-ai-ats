/**
 * Phase 4 verification resources: document checklists and uploads, employer verification, background checks, per job hiring settings,
 * the candidate's verification consent, and the portal message thread. Docs: docs/VERIFICATION.md, docs/PORTAL.md.
 */
import { z } from "zod";
import { E, audit, need } from "../ats/ctx";
import { loadApplicationForOffer } from "../offers/common";
import {
  cancelBackgroundCheck,
  listBackgroundChecks,
  OrderInput,
  orderBackgroundCheck,
  refreshBackgroundCheck,
  reviewBackgroundCheck,
} from "../verification/background";
import { CONSENT_TEXT, VERIFICATION_PURPOSES, recordConsent } from "../verification/consent";
import {
  ChecklistInput,
  ChecklistPatch,
  createChecklist,
  documentLink,
  listChecklists,
  reviewDocument,
  staffDocuments,
  staffRequestDocuments,
  updateChecklist,
} from "../verification/documents";
import {
  EmployerInput,
  ReplyInput,
  cancelVerification,
  createEmployerVerification,
  listEmployerVerifications,
  recordReply,
  remindVerification,
  sendDraftVerification,
} from "../verification/employer";
import {
  HiringSettingsInput,
  getHiringSettings,
  setHiringSettings,
} from "../verification/hiring-settings";
import { MessageInput, staffSay, staffThread } from "../portal/messages";
import { created, dry, dryBody, isSession, routeIn } from "./p4-kit";

const r = routeIn("Verification");

// ---- checklists -----------------------------------------------------------------------------------------------------------------------
r({
  method: "GET",
  path: "/checklists",
  operationId: "listChecklists",
  summary: "Document checklists (which documents a candidate must provide)",
  scope: "read",
  handler: (a) => listChecklists(a),
});
r({
  method: "POST",
  path: "/checklists",
  operationId: "createChecklist",
  summary: "Add a checklist for a job type or specific jobs. dry_run validates",
  scope: "write",
  body: ChecklistInput.and(dry),
  handler: async (a, c) => {
    const { dry_run, ...i } = c.body;
    return created(await createChecklist(a, i, { dryRun: dry_run }));
  },
});
r({
  method: "PATCH",
  path: "/checklists/{id}",
  operationId: "updateChecklist",
  summary: "Change a checklist",
  scope: "write",
  body: ChecklistPatch.and(dry),
  handler: (a, c) => {
    const { dry_run, ...p } = c.body;
    return updateChecklist(a, c.params.id, p, { dryRun: dry_run });
  },
});
r({
  method: "GET",
  path: "/jobs/{id}/hiring-settings",
  operationId: "getHiringSettings",
  summary: "Verification gate, checklist and letter template of a job",
  scope: "read",
  handler: (a, c) => getHiringSettings(a, c.params.id),
});
r({
  method: "PUT",
  path: "/jobs/{id}/hiring-settings",
  operationId: "setHiringSettings",
  summary:
    "Change the hiring settings of a job (does verification gate the final offer, which checklist and letter template)",
  scope: "write",
  body: HiringSettingsInput.and(dry),
  handler: (a, c) => {
    const { dry_run, ...p } = c.body;
    return setHiringSettings(a, c.params.id, p, { dryRun: dry_run });
  },
});

// ---- documents ------------------------------------------------------------------------------------------------------------------------
r({
  method: "GET",
  path: "/applications/{id}/documents",
  operationId: "applicationDocuments",
  summary: "Documents requested from and uploaded by the candidate",
  scope: "read",
  handler: (a, c) => staffDocuments(a, c.params.id),
});
r({
  method: "POST",
  path: "/applications/{id}/documents/request",
  operationId: "requestDocuments",
  summary:
    "Ask the candidate for the documents on the job's checklist (they upload them in the portal)",
  scope: "write",
  body: z.object({
    stage: z.enum(["pre_offer", "pre_joining", "all"]).default("all"),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) =>
    staffRequestDocuments(a, c.params.id, { stage: c.body.stage }, { dryRun: c.body.dry_run }),
});
r({
  method: "POST",
  path: "/documents/{id}/review",
  operationId: "reviewDocument",
  summary: "Accept an uploaded document or send it back with a note",
  scope: "write",
  body: z.object({
    decision: z.enum(["accept", "reject"]),
    note: z.string().max(300).optional(),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) =>
    reviewDocument(a, c.params.id, c.body.decision, c.body.note, {
      dryRun: c.body.dry_run,
      human: isSession(c),
    }),
});
r({
  method: "GET",
  path: "/documents/{id}/link",
  operationId: "documentLink",
  summary: "A 5 minute link to the uploaded file. Every use is audited",
  scope: "read",
  handler: (a, c) => documentLink(a, c.params.id),
});

// ---- consent --------------------------------------------------------------------------------------------------------------------------
r({
  method: "POST",
  path: "/applications/{id}/verification-consent",
  operationId: "recordVerificationConsent",
  summary:
    "Record that the candidate agreed (for example by email) to employer checks or a background check. They can also tick it themselves in the portal",
  scope: "write",
  body: z.object({
    purpose: z.enum(["verification", "background_check"]),
    note: z.string().min(3).max(300),
    dry_run: z.boolean().default(false),
  }),
  handler: async (a, c) => {
    need(a, "verification.manage");
    const { a: app } = await loadApplicationForOffer(a, c.params.id);
    // staff speaking for the candidate is the weakest consent there is: a person in the web app does it, an API key or agent does not
    if (!c.body.dry_run && !isSession(c))
      throw E.forbidden(
        "Recording a candidate's agreement needs a person in the Magnet web app. The candidate can also tick it in their portal.",
      );
    if (c.body.dry_run)
      return {
        dry_run: true,
        would: `Record the candidate's agreement to: ${CONSENT_TEXT[c.body.purpose as "verification" | "background_check"].text}`,
      };
    await recordConsent(a.db, a.workspaceId, app.candidateId, c.body.purpose, "staff");
    await audit(a, "consent.recorded_by_staff", "application", app.id, undefined, {
      purpose: c.body.purpose,
      note: c.body.note,
    });
    return { recorded: true, purposes: VERIFICATION_PURPOSES };
  },
});

// ---- employer verification ------------------------------------------------------------------------------------------------------------
r({
  method: "GET",
  path: "/applications/{id}/employer-verifications",
  operationId: "listEmployerVerifications",
  summary: "Employer checks of an application: sent, reminded, replied, with items to verify",
  scope: "read",
  handler: (a, c) => listEmployerVerifications(a, c.params.id),
});
r({
  method: "POST",
  path: "/applications/{id}/employer-verifications",
  operationId: "createEmployerVerification",
  summary:
    "Email a past employer's HR a secure reply form (needs the candidate's consent). send=false saves a draft",
  scope: "write",
  body: EmployerInput.and(dry),
  handler: async (a, c) => {
    const { dry_run, ...i } = c.body;
    return created(await createEmployerVerification(a, c.params.id, i, { dryRun: dry_run }));
  },
});
r({
  method: "POST",
  path: "/employer-verifications/{id}/send",
  operationId: "sendEmployerVerification",
  summary: "Send a saved draft",
  scope: "write",
  body: dryBody,
  handler: (a, c) => sendDraftVerification(a, c.params.id, { dryRun: c.body.dry_run }),
});
r({
  method: "POST",
  path: "/employer-verifications/{id}/remind",
  operationId: "remindEmployerVerification",
  summary:
    "Chase the employer now (a new link replaces the old one). The timer also chases every 3 days, twice, then closes after 14 days",
  scope: "write",
  body: dryBody,
  handler: (a, c) => remindVerification(a, c.params.id, { dryRun: c.body.dry_run }),
});
r({
  method: "POST",
  path: "/employer-verifications/{id}/cancel",
  operationId: "cancelEmployerVerification",
  summary: "Cancel the check; the employer's link stops working",
  scope: "write",
  body: dryBody,
  handler: (a, c) => cancelVerification(a, c.params.id, { dryRun: c.body.dry_run }),
});
r({
  method: "POST",
  path: "/employer-verifications/{id}/reply",
  operationId: "recordEmployerReply",
  summary: "Write down an answer that came by email or phone",
  scope: "write",
  body: ReplyInput.and(
    z.object({ via: z.enum(["email", "phone"]), dry_run: z.boolean().default(false) }),
  ),
  handler: (a, c) => {
    const { via, dry_run, ...reply } = c.body;
    return recordReply(a, c.params.id, reply, via, { dryRun: dry_run, human: isSession(c) });
  },
});

// ---- background checks ----------------------------------------------------------------------------------------------------------------
r({
  method: "GET",
  path: "/applications/{id}/background-checks",
  operationId: "listBackgroundChecks",
  summary: "Background checks of an application and the vendor that is switched on",
  scope: "read",
  handler: (a, c) => listBackgroundChecks(a, c.params.id),
});
r({
  method: "POST",
  path: "/applications/{id}/background-checks",
  operationId: "orderBackgroundCheck",
  summary:
    "Order a background check from the vendor that is switched on in Integrations (needs the candidate's agreement)",
  scope: "write",
  body: OrderInput.and(dry),
  handler: async (a, c) => {
    const { dry_run, ...i } = c.body;
    return created(
      await orderBackgroundCheck(a, c.params.id, i, { dryRun: dry_run, human: isSession(c) }),
    );
  },
});
r({
  method: "POST",
  path: "/background-checks/{id}/refresh",
  operationId: "refreshBackgroundCheck",
  summary: "Ask the vendor for the latest status now",
  scope: "write",
  body: dryBody,
  handler: async (a, c) =>
    c.body.dry_run
      ? { dry_run: true, would: "Ask the vendor for the status" }
      : refreshBackgroundCheck(a, c.params.id),
});
r({
  method: "POST",
  path: "/background-checks/{id}/cancel",
  operationId: "cancelBackgroundCheck",
  summary: "Cancel a running check",
  scope: "write",
  body: dryBody,
  handler: (a, c) => cancelBackgroundCheck(a, c.params.id, { dryRun: c.body.dry_run }),
});
r({
  method: "POST",
  path: "/background-checks/{id}/review",
  operationId: "reviewBackgroundCheck",
  summary:
    "A person reads the result and records cleared or concern. Web app only. A result never rejects or holds anyone by itself",
  scope: "write",
  body: z.object({
    decision: z.enum(["cleared", "concern"]),
    note: z.string().min(1).max(500),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) =>
    reviewBackgroundCheck(a, c.params.id, c.body.decision, c.body.note, {
      dryRun: c.body.dry_run,
      human: isSession(c),
    }),
});

// ---- portal messages (staff side) -----------------------------------------------------------------------------------------------------
r({
  method: "GET",
  path: "/applications/{id}/messages",
  operationId: "applicationMessages",
  summary: "The candidate portal message thread of an application",
  scope: "read",
  handler: (a, c) => staffThread(a, c.params.id),
});
r({
  method: "POST",
  path: "/applications/{id}/messages",
  operationId: "sendPortalMessage",
  summary:
    "Write to the candidate in their portal (an email nudge points them there). No pay or private details in the message",
  scope: "write",
  body: MessageInput.and(dry),
  handler: async (a, c) => {
    const { dry_run, ...m } = c.body;
    const out = await staffSay(a, c.params.id, m, { dryRun: dry_run });
    return dry_run ? out : created(out);
  },
});

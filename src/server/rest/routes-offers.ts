/**
 * Phase 4 resources: offers, letter templates, the approval settings, the HRIS hand-off, analytics.
 * Rules over HTTP: approving, sending and handing off need the signed-in web session (an API key gets 403); pay only reaches roles with the
 * compensation privilege; writes take dry_run. Docs: docs/OFFERS.md, docs/mcp-tools/offers.md.
 */
import { z } from "zod";
import { E, need } from "../ats/ctx";
import { offerAnalytics } from "../offers/analytics";
import { handoffOffer } from "../offers/handoff";
import { loadOffer } from "../offers/common";
import {
  OfferFilters,
  OfferInput,
  OfferPatch,
  createOffer,
  decideOffer,
  getOffer,
  listOffers,
  offersOfApplication,
  sendOffer,
  submitOffer,
  updateOffer,
  withdrawOffer,
} from "../offers/service";
import { getOfferSettings, saveOfferSettings, OfferSettings } from "../offers/settings";
import {
  TemplateInput,
  TemplatePatch,
  createTemplate,
  listTemplates,
  updateTemplate,
} from "../offers/templates";
import { reconcileOffers, syncOne } from "../offers/webhook";
import { verificationGate } from "../verification/gate";
import { loadApplicationForOffer } from "../offers/common";
import { created, dry, dryBody, isSession, routeIn } from "./p4-kit";

const r = routeIn("Offers");

// static paths first: the router takes the first match
r({
  method: "GET",
  path: "/offers/analytics",
  operationId: "offerAnalytics",
  summary:
    "Offer acceptance rate, time to sign, decline reasons and counter offers (counts only, no pay)",
  scope: "read",
  query: z.object({ since: z.string().date().optional(), job_id: z.string().uuid().optional() }),
  handler: (a, c) => offerAnalytics(a, c.query),
});
r({
  method: "GET",
  path: "/offers/templates",
  operationId: "listOfferTemplates",
  summary: "Offer letter templates (the default points at the HRIS's built-in Offer letter)",
  scope: "read",
  handler: async (a) => ({ templates: await listTemplates(a) }),
});
r({
  method: "POST",
  path: "/offers/templates",
  operationId: "createOfferTemplate",
  summary: "Add a letter template. Magnet Admin only. dry_run validates",
  scope: "write",
  body: TemplateInput.and(dry),
  handler: async (a, c) => {
    const { dry_run, ...t } = c.body;
    return created(await createTemplate(a, t, { dryRun: dry_run }));
  },
});
r({
  method: "PATCH",
  path: "/offers/templates/{id}",
  operationId: "updateOfferTemplate",
  summary: "Change a letter template. Magnet Admin only",
  scope: "write",
  body: TemplatePatch.and(dry),
  handler: (a, c) => {
    const { dry_run, ...p } = c.body;
    return updateTemplate(a, c.params.id, p, { dryRun: dry_run });
  },
});
r({
  method: "GET",
  path: "/offers/settings",
  operationId: "getOfferSettings",
  summary:
    "Approval chain, validity days, decision link hours and the owner switch that hires on signature",
  scope: "read",
  handler: async (a) => {
    need(a, "offers.view");
    return getOfferSettings(a.db, a.workspaceId);
  },
});
r({
  method: "PUT",
  path: "/offers/settings",
  operationId: "saveOfferSettings",
  summary:
    "Change offer settings. Magnet Admin only. HR must stay in the approval chain. The hire-on-signature switch is off by default",
  scope: "write",
  body: OfferSettings.partial().and(dry),
  handler: async (a, c) => {
    const { dry_run, ...p } = c.body;
    if (!isSession(c) && p.auto_hire_on_signed !== undefined)
      throw E.forbidden(
        "The hire-on-signature switch is the owner's: change it in the Magnet web app.",
      );
    if (dry_run)
      return { dry_run: true, would: "Save the offer settings", changes: Object.keys(p) };
    return saveOfferSettings(a, p);
  },
});
r({
  method: "POST",
  path: "/offers/sync",
  operationId: "syncOffers",
  summary:
    "Re-read open offers from HRIS now (the timer does this every minute) and close expired ones",
  scope: "write",
  body: dryBody,
  handler: async (a, c) => {
    need(a, "offers.manage");
    if (c.body.dry_run) return { dry_run: true, would: "Check every open offer with HRIS" };
    return reconcileOffers(a.db, a.workspaceId);
  },
});

r({
  method: "GET",
  path: "/offers",
  operationId: "listOffers",
  summary: "Offers you may see (no pay in the list). Filter by status, job, application or text",
  scope: "read",
  query: OfferFilters,
  handler: (a, c) => listOffers(a, c.query),
});
r({
  method: "POST",
  path: "/offers",
  operationId: "createOffer",
  summary:
    "Make a draft offer for an application: designation, joining date, pay (CTC and components). dry_run validates and previews the letter",
  scope: "write",
  body: OfferInput.and(dry),
  handler: async (a, c) => {
    const { dry_run, ...i } = c.body;
    return created(await createOffer(a, i, { dryRun: dry_run }));
  },
});
r({
  method: "GET",
  path: "/applications/{id}/offers",
  operationId: "offersOfApplication",
  summary: "Offers of one application (what Candidate 360 shows)",
  scope: "read",
  handler: (a, c) => offersOfApplication(a, c.params.id),
});
r({
  method: "GET",
  path: "/offers/{id}",
  operationId: "getOffer",
  summary:
    "One offer with approvals, timeline and HRIS ids. Pay and the letter only for roles with the compensation privilege; reading them is audited",
  scope: "read",
  handler: (a, c) => getOffer(a, c.params.id),
});
r({
  method: "PATCH",
  path: "/offers/{id}",
  operationId: "updateOffer",
  summary: "Change a draft or sent-back offer. A sent-back offer becomes a new version",
  scope: "write",
  body: OfferPatch.and(dry),
  handler: (a, c) => {
    const { dry_run, ...p } = c.body;
    return updateOffer(a, c.params.id, p, { dryRun: dry_run });
  },
});
r({
  method: "POST",
  path: "/offers/{id}/submit",
  operationId: "submitOffer",
  summary:
    "Ask HR to approve this offer (notifies the approvers in Teams). dry_run lists what is missing",
  scope: "write",
  body: dryBody,
  handler: (a, c) => submitOffer(a, c.params.id, { dryRun: c.body.dry_run }),
});
r({
  method: "POST",
  path: "/offers/{id}/decision",
  operationId: "decideOffer",
  summary:
    "Approve or send back the current approval step. Web app only: a person must click. An API key answers 403",
  scope: "write",
  body: z.object({
    decision: z.enum(["approve", "reject"]),
    comment: z.string().max(1000).optional(),
    dry_run: z.boolean().default(false),
  }),
  handler: async (a, c) => {
    if (c.body.dry_run) {
      need(a, "offers.approve");
      const o = await loadOffer(a, c.params.id);
      return {
        dry_run: true,
        would: `${c.body.decision === "approve" ? "Approve" : "Send back"} ${o.code}`,
        needs_person_in_web_app: !isSession(c),
      };
    }
    return decideOffer(a, c.params.id, c.body.decision, c.body.comment, {
      human: isSession(c),
      via: "web",
    });
  },
});
r({
  method: "POST",
  path: "/offers/{id}/send",
  operationId: "sendOffer",
  summary:
    "Send an approved offer: creates the applicant, offer and signature request in HRIS (safe to repeat) and tells the candidate. Web app only. The verification gate can be overridden by a Magnet Admin with a reason",
  scope: "write",
  body: z.object({
    override_verification: z.string().max(300).optional(),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) =>
    sendOffer(a, c.params.id, {
      human: isSession(c),
      dryRun: c.body.dry_run,
      overrideVerification: c.body.override_verification,
    }),
});
r({
  method: "POST",
  path: "/offers/{id}/withdraw",
  operationId: "withdrawOffer",
  summary:
    "Withdraw an offer that is not signed yet; the signature request is cancelled in HRIS",
  scope: "write",
  body: z.object({ reason: z.string().min(1).max(300), dry_run: z.boolean().default(false) }),
  handler: (a, c) => withdrawOffer(a, c.params.id, c.body.reason, { dryRun: c.body.dry_run }),
});
r({
  method: "POST",
  path: "/offers/{id}/handoff",
  operationId: "handoffOffer",
  summary:
    "After the letter is signed: send the onboarding form or create the pending Employee in HRIS (never twice). Optional mark_hired moves the application to Hired. Web app only",
  scope: "write",
  body: z.object({
    mode: z.enum(["form_request", "direct_employee"]).default("form_request"),
    mark_hired: z.boolean().default(false),
    allow_missing_documents: z.boolean().default(false),
    dry_run: z.boolean().default(false),
  }),
  handler: (a, c) =>
    handoffOffer(a, c.params.id, {
      human: isSession(c),
      mode: c.body.mode,
      markHired: c.body.mark_hired,
      allowMissingDocuments: c.body.allow_missing_documents,
      dryRun: c.body.dry_run,
    }),
});
r({
  method: "POST",
  path: "/offers/{id}/refresh",
  operationId: "refreshOffer",
  summary: "Re-read this offer from HRIS now (signature and onboarding state)",
  scope: "write",
  body: dryBody,
  handler: async (a, c) => {
    need(a, "offers.manage");
    const o = await loadOffer(a, c.params.id);
    if (c.body.dry_run) return { dry_run: true, would: `Ask HRIS for the state of ${o.code}` };
    const res = await syncOne(a.db, a.workspaceId, o);
    return { ...res, offer: await getOffer(a, o.id) };
  },
});
r({
  method: "GET",
  path: "/applications/{id}/verification-gate",
  operationId: "verificationGate",
  summary:
    "Is the application ready for its final offer? Lists what blocks it (documents, employer answers, background check)",
  scope: "read",
  handler: async (a, c) => {
    need(a, "verification.view");
    const { a: app } = await loadApplicationForOffer(a, c.params.id);
    return verificationGate(a.db, app.id, app.jobId);
  },
});

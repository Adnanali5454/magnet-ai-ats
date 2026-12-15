/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Phase 4 MCP tools: offers. Docs: docs/mcp-tools/offers.md.
 * Not available over MCP on purpose: approving or sending back an offer, sending it, handing a joiner to HRIS. A person does those in the web app.
 */
import { z } from "zod";
import { offerAnalytics } from "../../offers/analytics";
import { loadOffer } from "../../offers/common";
import {
  OfferInput,
  OfferPatch,
  createOffer,
  getOffer,
  listOffers,
  offersOfApplication,
  submitOffer,
  updateOffer,
  withdrawOffer,
} from "../../offers/service";
import { getOfferSettings } from "../../offers/settings";
import { listTemplates } from "../../offers/templates";
import { syncOne } from "../../offers/webhook";
import { need } from "../../ats/ctx";
import { mcpGroup, uuid } from "./p4-kit";

const { read, write } = mcpGroup("offers");

read({
  name: "offers_list",
  title: "List offers",
  description:
    "Offers you may see (no pay in the list). Filter by status, job_id, application_id or text q.",
  shape: {
    status: z.string().max(30).optional(),
    job_id: uuid.optional(),
    application_id: uuid.optional(),
    q: z.string().max(80).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  },
  run: (a, x) => listOffers(a, x),
});
read({
  name: "offers_get",
  title: "Get an offer",
  description:
    "One offer with approvals, timeline and HRIS ids. Pay and the letter text appear only if the person behind the key has the compensation privilege (reading them is audited).",
  shape: { offer_id: uuid },
  run: (a, x) => getOffer(a, x.offer_id),
});
read({
  name: "offers_for_application",
  title: "Offers of an application",
  description: "Offers of one application.",
  shape: { application_id: uuid },
  run: (a, x) => offersOfApplication(a, x.application_id),
});
read({
  name: "offers_templates",
  title: "Offer letter templates",
  description: "Letter templates (the default uses the HRIS's built-in Offer letter).",
  run: async (a) => ({ templates: await listTemplates(a) }),
});
read({
  name: "offers_settings",
  title: "Offer settings",
  description:
    "Approval chain (HR approves every offer), validity days, decision link hours, and whether a signed offer hires automatically (off unless the owner turned it on).",
  run: async (a) => {
    need(a, "offers.view");
    return getOfferSettings(a.db, a.workspaceId);
  },
});
read({
  name: "offers_analytics",
  title: "Offer analytics",
  description:
    "Acceptance rate, hours to sign, decline reasons and counter offers. Counts only, no pay.",
  shape: { since: z.string().date().optional(), job_id: uuid.optional() },
  run: (a, x) => offerAnalytics(a, x),
});
write({
  name: "offers_create",
  title: "Make a draft offer",
  description:
    "Creates a draft offer for an application: designation, joining date (yyyy-mm-dd), pay as `compensation` {currency, annual_ctc, components:[{name, kind, annual}]}. The components must add up to annual_ctc. dry_run validates and says which letter fields are missing.",
  shape: { offer: OfferInput as unknown as z.ZodType<any> },
  run: (a, x, dryRun) => createOffer(a, x.offer, { dryRun }),
});
write({
  name: "offers_update",
  title: "Change a draft offer",
  description: "Changes a draft or sent-back offer (a sent-back offer becomes a new version).",
  shape: { offer_id: uuid, changes: OfferPatch as unknown as z.ZodType<any> },
  run: (a, x, dryRun) => updateOffer(a, x.offer_id, x.changes, { dryRun }),
});
write({
  name: "offers_submit",
  title: "Ask HR to approve an offer",
  description:
    "Sends the draft to the approval chain and tells the approvers in Teams. The approvers decide in the web app; an agent cannot approve.",
  shape: { offer_id: uuid },
  run: (a, x, dryRun) => submitOffer(a, x.offer_id, { dryRun }),
});
write({
  name: "offers_withdraw",
  title: "Withdraw an offer",
  description:
    "Withdraws an offer that is not signed yet; the signature request is cancelled in HRIS.",
  shape: { offer_id: uuid, reason: z.string().min(1).max(300) },
  run: (a, x, dryRun) => withdrawOffer(a, x.offer_id, x.reason, { dryRun }),
});
write({
  name: "offers_refresh",
  title: "Refresh an offer from HRIS",
  description: "Re-reads the signature and onboarding state of one offer from HRIS now.",
  shape: { offer_id: uuid },
  run: async (a, x, dryRun) => {
    need(a, "offers.manage");
    const o = await loadOffer(a, x.offer_id);
    if (dryRun) return { dry_run: true, would: `Ask HRIS for the state of ${o.code}` };
    return { ...(await syncOne(a.db, a.workspaceId, o)), offer: await getOffer(a, o.id) };
  },
});

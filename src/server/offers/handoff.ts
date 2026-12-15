/**
 * Hand-off to HRIS (plan 7.10): after the letter is signed, a person starts onboarding. The bridge creates the Employee Onboarding
 * (a pending Employee that HR approves) or, when HR chooses, the pending Employee directly. Calling this twice never creates a second record.
 * Moving the candidate to Hired is a separate human choice (`markHired`), never automatic here.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { jobStages, offers } from "../db/schema";
import { E, audit, fire, need, type Actor } from "../ats/ctx";
import { appUrl } from "../env";
import { getStorage } from "../intake/storage";
import { moveApplication } from "../ats/applications";
import { addOfferEvent, loadOffer, offerView } from "./common";
import { pushOnboarding } from "./bridge-sync";
import { acceptedDocuments, missingForJoining } from "../verification/documents";

export interface HandoffOpts {
  human: boolean;
  mode?: "form_request" | "direct_employee";
  markHired?: boolean;
  allowMissingDocuments?: boolean;
  dryRun?: boolean;
}

export async function handoffOffer(actor: Actor, id: string, opts: HandoffOpts) {
  need(actor, "offers.handoff");
  if (!opts.human)
    throw E.forbidden(
      "Handing a new joiner to HRIS needs a person in the Magnet web app. An API key or agent cannot do it.",
    );
  const o = await loadOffer(actor, id);
  if (o.status !== "signed") throw E.conflict("The letter must be signed before onboarding starts");
  const mode = opts.mode ?? "form_request";
  const missing = await missingForJoining(actor.db, o.applicationId);
  const already = o.handoffStatus !== "none" && o.handoffStatus !== "failed";
  if (opts.dryRun)
    return {
      dry_run: true,
      ok: missing.length === 0 || !!opts.allowMissingDocuments,
      already_done: already,
      missing_documents: missing,
      would: already
        ? "Nothing: onboarding was already started (calling again is safe)"
        : mode === "direct_employee"
          ? "Create the pending Employee in HRIS directly"
          : "Send the onboarding form in HRIS; HR then approves the pending Employee",
    };
  if (already) {
    // started before (maybe in another mode): never push a second onboarding. A person may still ask to move the candidate to Hired.
    let hired: { done: boolean; error?: string } | undefined;
    if (opts.markHired) {
      hired = await hire(actor, o.applicationId, o.jobId);
      if (hired.done)
        await addOfferEvent(actor.db, actor.workspaceId, o.id, "marked_hired", actor.label, {});
    }
    return { ...(await offerView(actor, o)), hired, already_done: true };
  }
  if (missing.length && !opts.allowMissingDocuments)
    throw Object.assign(
      E.conflict(`Documents still needed before joining: ${missing.join(", ")}`),
      {
        details: { missing_documents: missing },
      },
    );
  const docs = await acceptedDocuments(actor.db, o.applicationId);
  const storage = getStorage();
  const documents = [];
  for (const d of docs) {
    let url: string | null = null;
    if (d.storageKey) {
      const raw = await storage.presignGet(d.storageKey, {
        expiresInSeconds: 300,
        filename: d.originalName ?? undefined,
      });
      url = raw.startsWith("/") ? `${appUrl()}${raw}` : raw;
    }
    documents.push({
      key: d.itemKey,
      label: d.label,
      name: d.originalName,
      mime: d.mime,
      size: d.sizeBytes,
      sha256: d.sha256,
      url,
    });
  }
  let res;
  try {
    res = await pushOnboarding(actor.db, o, mode, documents);
  } catch (e) {
    await actor.db
      .update(offers)
      .set({
        handoffStatus: "failed",
        handoffError: e instanceof Error ? e.message.slice(0, 300) : "failed",
      })
      .where(and(eq(offers.id, o.id), inArray(offers.handoffStatus, ["none", "failed"])));
    await addOfferEvent(actor.db, actor.workspaceId, o.id, "handoff_failed", actor.label, {});
    await fire(actor, "handoff.failed", { offer_id: o.id, application_id: o.applicationId });
    throw e;
  }
  const r = res.result;
  // the guard is in the UPDATE: a second click, or a HRIS webhook that already moved the hand-off on, is never overwritten or lowered
  const [done] = await actor.db
    .update(offers)
    .set({
      hrisOnboarding: r.onboarding,
      hrisEmployee: r.employee ?? o.hrisEmployee,
      handoffStatus: r.status === "approved" ? "approved" : r.employee ? "created" : "pending",
      handoffError: null,
      handoffBy: actor.userId,
      handoffAt: new Date(),
    })
    .where(and(eq(offers.id, o.id), inArray(offers.handoffStatus, ["none", "failed"])))
    .returning();
  if (!done) {
    const [cur] = await actor.db.select().from(offers).where(eq(offers.id, o.id));
    return { ...(await offerView(actor, cur)), already_done: true };
  }
  const row = done;
  await addOfferEvent(actor.db, actor.workspaceId, o.id, "handoff", actor.label, {
    mode,
    onboarding: r.onboarding,
    employee: r.employee ?? null,
    replayed: res.replayed,
    documents: documents.length,
  });
  await audit(
    actor,
    "offer.handoff",
    "offer",
    o.id,
    { handoff: o.handoffStatus },
    { handoff: row.handoffStatus, mode, onboarding: r.onboarding },
  );
  await fire(actor, "handoff.completed", {
    offer_id: o.id,
    application_id: o.applicationId,
    job_id: o.jobId,
    onboarding: r.onboarding,
  });
  let hired: { done: boolean; error?: string } | undefined;
  if (opts.markHired) {
    hired = await hire(actor, o.applicationId, o.jobId);
    if (hired.done)
      await addOfferEvent(actor.db, actor.workspaceId, o.id, "marked_hired", actor.label, {});
  }
  return { ...(await offerView(actor, row)), hired };
}

/** A human click that moves the application to the job's Hired stage. */
async function hire(actor: Actor, applicationId: string, jobId: string) {
  const stages = await actor.db
    .select()
    .from(jobStages)
    .where(and(eq(jobStages.jobId, jobId), eq(jobStages.kind, "hired")))
    .orderBy(asc(jobStages.position));
  const to = stages[0];
  if (!to) return { done: false, error: "This job has no Hired stage" };
  try {
    await moveApplication(actor, applicationId, to.id);
    return { done: true };
  } catch (e) {
    return { done: false, error: e instanceof Error ? e.message : "Could not move to Hired" };
  }
}

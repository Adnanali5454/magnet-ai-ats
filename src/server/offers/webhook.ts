/**
 * Events from HRIS (signature.* and onboarding.*, employee.created). Rules:
 *   - the Standard Webhooks signature must verify against HRIS_WEBHOOK_SECRET (several secrets separated by commas allow rotation);
 *   - an event id (webhook-id) is applied once: a redelivery gets a 200 and changes nothing;
 *   - states only move forward (viewed never undoes signed), and an event for an offer we do not know is acknowledged and ignored;
 *   - a signed letter updates the offer at once (well inside the one minute pass mark) and a timer re-reads the bridge as a safety net.
 * The body shape is Magnet's expectation of the HRIS's outbound webhooks ({id, type, data}); see docs/OFFERS.md "Bridge contract".
 */
import { and, eq, inArray, lt, or } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  applicationEvents,
  applications,
  candidates,
  hrisWebhookEvents,
  jobStages,
  offers,
} from "../db/schema";
import { audit, fire } from "../ats/ctx";
import { bridge, bridgeConfigured, BridgeError } from "../hris/bridge";
import { appUrl } from "../env";
import { log } from "../log";
import { moveApplication } from "../ats/applications";
import { hit } from "../careers/guards";
import { verifyStandardWebhook } from "../webhooks/signing";
import { sayToCandidate } from "../portal/messages";
import { requestPreJoining } from "../verification/documents";
import { addOfferEvent, systemActor, type OfferRow } from "./common";
import { markViewed } from "./service";
import { getOfferSettings } from "./settings";
import { postTeamsCard, resultCard } from "./teams";
import { pushVoid } from "./bridge-sync";
import { INTERNAL_WORKSPACE_SLUG } from "../services/bootstrap";
import { workspaces } from "../db/schema";

export const MAX_BODY = 256 * 1024;

export const webhookSecrets = () =>
  (process.env.HRIS_WEBHOOK_SECRET ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

export interface HrisEvent {
  id: string;
  type: string;
  data: Record<string, unknown>;
}

const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const isUuid = (v: string | null) =>
  !!v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

async function findOffer(
  db: Db,
  ws: string,
  data: Record<string, unknown>,
): Promise<OfferRow | null> {
  const mid = str(data.magnet_offer_id);
  const sig = str(data.signature_request);
  const jo = str(data.job_offer);
  const conds = [];
  if (isUuid(mid)) conds.push(eq(offers.id, mid!));
  if (sig) conds.push(eq(offers.hrisSignatureRequest, sig));
  if (jo) conds.push(eq(offers.hrisOffer, jo));
  if (!conds.length) return null;
  const [o] = await db
    .select()
    .from(offers)
    .where(and(eq(offers.workspaceId, ws), or(...conds)));
  return o ?? null;
}

async function onSigned(
  db: Db,
  ws: string,
  o: OfferRow,
  data: Record<string, unknown>,
  via: string,
) {
  if (o.status === "signed") return { outcome: "ignored", detail: "already signed" };
  if (!["sent", "viewed", "approved"].includes(o.status)) {
    await addOfferEvent(db, ws, o.id, "signed_after_close", via, { status_was: o.status });
    return { outcome: "ignored", detail: `signed while ${o.status}: needs a person to look` };
  }
  const when = str(data.signed_at) ? new Date(str(data.signed_at)!) : new Date();
  const signedAt = Number.isNaN(when.getTime()) ? new Date() : when;
  const done = await db
    .update(offers)
    .set({
      status: "signed",
      signedAt,
      viewedAt: o.viewedAt ?? signedAt,
      candidateResponse: "accepted",
      candidateRespondedAt: o.candidateRespondedAt ?? signedAt,
    })
    .where(and(eq(offers.id, o.id), inArray(offers.status, ["sent", "viewed", "approved"])))
    .returning();
  if (!done.length) return { outcome: "ignored", detail: "already moved on" };
  const sys = systemActor(db, ws, via);
  await db.insert(applicationEvents).values({
    workspaceId: ws,
    candidateId: o.candidateId,
    applicationId: o.applicationId,
    jobId: o.jobId,
    type: "offer_signed",
    actorLabel: via,
    data: { offer_id: o.id, code: o.code },
  });
  await db
    .update(candidates)
    .set({ lastActivityAt: new Date() })
    .where(eq(candidates.id, o.candidateId));
  await db
    .update(applications)
    .set({ lastActivityAt: new Date() })
    .where(eq(applications.id, o.applicationId));
  await addOfferEvent(db, ws, o.id, "signed", via, { signature_request: o.hrisSignatureRequest });
  await audit(sys, "offer.signed", "offer", o.id, { status: o.status }, { status: "signed", via });
  await fire(sys, "offer.signed", {
    offer_id: o.id,
    application_id: o.applicationId,
    job_id: o.jobId,
    candidate_id: o.candidateId,
  });
  // the pre-joining form: ask for the remaining documents and say thanks
  const app = { id: o.applicationId, candidateId: o.candidateId, jobId: o.jobId };
  const req = await requestPreJoining(db, ws, app);
  await sayToCandidate(
    db,
    ws,
    app,
    req.created
      ? "Thank you for signing. Please upload your joining documents in the Documents tab so we can get you started."
      : "Thank you for signing. We will be in touch about your joining day.",
    { userId: null, label: "Hiring team" },
    { email: { subject: "Thank you for signing", template: "offer_signed" } },
  );
  await postTeamsCard(
    db,
    ws,
    resultCard({
      offerCode: o.code,
      text: "The candidate signed the letter. Start onboarding when the joining documents are in.",
      openUrl: `${appUrl()}/offers/${o.id}`,
    }),
  );
  const settings = await getOfferSettings(db, ws);
  if (settings.auto_hire_on_signed) {
    // the owner's switch: a logged automation rule, not a person. Off unless Settings > Offers turns it on.
    const [to] = await db
      .select()
      .from(jobStages)
      .where(and(eq(jobStages.jobId, o.jobId), eq(jobStages.kind, "hired")));
    if (to) {
      const rule = systemActor(db, ws, "automation:auto_hire_on_signed");
      try {
        await moveApplication(rule, o.applicationId, to.id);
        await audit(
          rule,
          "automation.auto_hire_on_signed",
          "application",
          o.applicationId,
          undefined,
          { offer_id: o.id },
        );
        await addOfferEvent(db, ws, o.id, "auto_hired", "automation:auto_hire_on_signed", {});
      } catch (e) {
        await addOfferEvent(db, ws, o.id, "auto_hire_failed", "automation:auto_hire_on_signed", {
          reason: e instanceof Error ? e.message.slice(0, 200) : "?",
        });
      }
    }
  }
  return { outcome: "applied" };
}

async function onClosed(
  db: Db,
  ws: string,
  o: OfferRow,
  kind: "declined" | "expired",
  via: string,
) {
  if (!["sent", "viewed"].includes(o.status))
    return { outcome: "ignored", detail: `already ${o.status}` };
  const now = new Date();
  const r = await db
    .update(offers)
    .set(
      kind === "declined"
        ? {
            status: "declined",
            declinedAt: now,
            candidateResponse: "declined",
            candidateRespondedAt: now,
            declineReason: o.declineReason ?? "Declined when signing",
          }
        : { status: "expired" },
    )
    .where(and(eq(offers.id, o.id), inArray(offers.status, ["sent", "viewed"])))
    .returning({ id: offers.id });
  if (!r.length) return { outcome: "ignored", detail: "already moved on" };
  const sys = systemActor(db, ws, via);
  await addOfferEvent(db, ws, o.id, kind, via, {});
  await audit(sys, `offer.${kind}`, "offer", o.id, { status: o.status }, { status: kind, via });
  await fire(sys, kind === "declined" ? "offer.declined" : "offer.expired", {
    offer_id: o.id,
    application_id: o.applicationId,
    job_id: o.jobId,
  });
  return { outcome: "applied" };
}

async function onOnboarding(
  db: Db,
  ws: string,
  o: OfferRow,
  type: string,
  data: Record<string, unknown>,
  via: string,
) {
  const employee = str(data.employee);
  const set: Partial<typeof offers.$inferInsert> = {};
  if (type === "onboarding.approved") set.handoffStatus = "approved";
  else if (type === "onboarding.rejected") set.handoffStatus = "rejected";
  else if (type === "employee.created" && o.handoffStatus !== "approved")
    set.handoffStatus = "created";
  if (employee) set.hrisEmployee = employee;
  if (str(data.onboarding)) set.hrisOnboarding = str(data.onboarding);
  if (!Object.keys(set).length) return { outcome: "ignored" };
  // approved is final: a late "created" never takes it back
  if (o.handoffStatus === "approved" && set.handoffStatus && set.handoffStatus !== "approved")
    delete set.handoffStatus;
  await db.update(offers).set(set).where(eq(offers.id, o.id));
  const sys = systemActor(db, ws, via);
  await addOfferEvent(db, ws, o.id, type, via, { employee });
  await audit(
    sys,
    `offer.${type.replace(".", "_")}`,
    "offer",
    o.id,
    { handoff: o.handoffStatus },
    { handoff: set.handoffStatus ?? o.handoffStatus },
  );
  await fire(
    sys,
    type === "onboarding.rejected"
      ? "onboarding.rejected"
      : type === "onboarding.approved"
        ? "onboarding.approved"
        : "employee.created",
    { offer_id: o.id, application_id: o.applicationId, job_id: o.jobId },
  );
  return { outcome: "applied" };
}

/** Applies one event. Safe to call twice. */
export async function applyHrisEvent(db: Db, ws: string, ev: HrisEvent, via = "HRIS") {
  const o = await findOffer(db, ws, ev.data);
  if (!o)
    return { outcome: "ignored", detail: "no matching offer", offerId: null as string | null };
  let res: { outcome: string; detail?: string };
  switch (ev.type) {
    case "signature.viewed":
      res = (await markViewed(db, ws, o, via))
        ? { outcome: "applied" }
        : { outcome: "ignored", detail: "already past sent" };
      break;
    case "signature.signed":
    case "signature.completed":
      res = await onSigned(db, ws, o, ev.data, via);
      break;
    case "signature.declined":
      res = await onClosed(db, ws, o, "declined", via);
      break;
    case "signature.expired":
      res = await onClosed(db, ws, o, "expired", via);
      break;
    case "onboarding.approved":
    case "onboarding.rejected":
    case "employee.created":
      res = await onOnboarding(db, ws, o, ev.type, ev.data, via);
      break;
    default:
      res = { outcome: "ignored", detail: "not an event Magnet uses" };
  }
  return { ...res, offerId: o.id };
}

export async function internalWorkspaceId(db: Db): Promise<string | null> {
  const [w] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.slug, INTERNAL_WORKSPACE_SLUG));
  return w?.id ?? null;
}

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

/** POST /api/hris/webhook */
export async function receiveHrisWebhook(
  db: Db,
  request: Request,
  ip: string | null,
): Promise<Response> {
  if (request.method !== "POST") return reply(405, { error: "POST only" });
  if (!hit(`hris-hook:${ip ?? "?"}`, Number(process.env.HRIS_WEBHOOK_PER_MIN) || 600, 60_000))
    return reply(429, { error: "Too many requests" });
  const secrets = webhookSecrets();
  if (!secrets.length)
    return reply(503, { error: "HRIS events are not set up (HRIS_WEBHOOK_SECRET)" });
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY) return reply(413, { error: "Too large" });
  const body = await request.text();
  if (body.length > MAX_BODY) return reply(413, { error: "Too large" });
  const headers = {
    "webhook-id": request.headers.get("webhook-id") ?? "",
    "webhook-timestamp": request.headers.get("webhook-timestamp") ?? "",
    "webhook-signature": request.headers.get("webhook-signature") ?? "",
  };
  if (!secrets.some((s) => verifyStandardWebhook(s, headers, body)))
    return reply(401, { error: "Bad signature" });
  let parsed: { type?: unknown; event?: unknown; data?: unknown };
  try {
    parsed = JSON.parse(body);
  } catch {
    return reply(400, { error: "Body must be JSON" });
  }
  const type = str(parsed.type) ?? str(parsed.event);
  const data =
    parsed.data && typeof parsed.data === "object" ? (parsed.data as Record<string, unknown>) : {};
  if (!type) return reply(400, { error: "Missing event type" });
  const ws = await internalWorkspaceId(db);
  if (!ws) return reply(503, { error: "Not ready" });
  const eventId = headers["webhook-id"];
  const ins = await db
    .insert(hrisWebhookEvents)
    .values({ workspaceId: ws, eventId, type })
    .onConflictDoNothing()
    .returning({ id: hrisWebhookEvents.id });
  if (!ins.length) {
    const [prev] = await db
      .select()
      .from(hrisWebhookEvents)
      .where(and(eq(hrisWebhookEvents.workspaceId, ws), eq(hrisWebhookEvents.eventId, eventId)));
    if (prev && prev.outcome !== "received" && prev.outcome !== "failed")
      return reply(200, { ok: true, duplicate: true });
  }
  try {
    const r = await applyHrisEvent(db, ws, { id: eventId, type, data }, "HRIS");
    await db
      .update(hrisWebhookEvents)
      .set({
        outcome: r.outcome,
        detail: r.detail ?? null,
        offerId: r.offerId,
        processedAt: new Date(),
      })
      .where(and(eq(hrisWebhookEvents.workspaceId, ws), eq(hrisWebhookEvents.eventId, eventId)));
    return reply(200, { ok: true, outcome: r.outcome });
  } catch (e) {
    log.error("hris webhook failed", { type, error: e instanceof Error ? e.message : "?" });
    await db
      .update(hrisWebhookEvents)
      .set({ outcome: "failed", detail: e instanceof Error ? e.message.slice(0, 200) : "failed" })
      .where(and(eq(hrisWebhookEvents.workspaceId, ws), eq(hrisWebhookEvents.eventId, eventId)));
    // 500 asks HRIS to deliver again
    return reply(500, { error: "Could not apply the event, please retry" });
  }
}

// ---- safety net -----------------------------------------------------------------------------------------------------------------------

/** Re-reads one offer from the bridge status read. Returns true when something changed. */
export async function syncOne(
  db: Db,
  ws: string,
  o: OfferRow,
): Promise<{ changed: boolean; unsupported: boolean }> {
  if (!bridgeConfigured() || !o.hrisOffer) return { changed: false, unsupported: false };
  try {
    const st = await bridge.offerStatus(o.id);
    const data = {
      magnet_offer_id: o.id,
      signature_request: st.signature_request,
      signed_at: st.signed_at,
      employee: st.employee,
    };
    let r: { outcome: string } | null = null;
    if (st.status === "signed" && o.status !== "signed")
      r = await applyHrisEvent(
        db,
        ws,
        { id: "poll", type: "signature.signed", data },
        "HRIS (check)",
      );
    else if (st.status === "viewed" && o.status === "sent")
      r = await applyHrisEvent(
        db,
        ws,
        { id: "poll", type: "signature.viewed", data },
        "HRIS (check)",
      );
    else if (st.status === "declined" && o.status !== "signed")
      r = await applyHrisEvent(
        db,
        ws,
        { id: "poll", type: "signature.declined", data },
        "HRIS (check)",
      );
    else if (st.status === "expired" && o.status !== "signed")
      r = await applyHrisEvent(
        db,
        ws,
        { id: "poll", type: "signature.expired", data },
        "HRIS (check)",
      );
    if (
      o.status === "signed" &&
      st.onboarding_status === "approved" &&
      o.handoffStatus !== "approved"
    )
      r = await applyHrisEvent(
        db,
        ws,
        {
          id: "poll",
          type: "onboarding.approved",
          data: { ...data, onboarding: o.hrisOnboarding },
        },
        "HRIS (check)",
      );
    return { changed: r?.outcome === "applied", unsupported: false };
  } catch (e) {
    return {
      changed: false,
      unsupported: e instanceof BridgeError && (e.code === "rejected" || e.code === "bad_response"),
    };
  }
}

/**
 * Every minute: re-read open offers from the bridge (if it offers the status read), so a lost webhook still lands within the minute,
 * and close offers whose validity date has passed. Returns counts.
 */
export async function reconcileOffers(db: Db, ws: string, now = new Date()) {
  const out = { checked: 0, updated: 0, expired: 0, unsupported: false };
  const open = await db
    .select()
    .from(offers)
    .where(and(eq(offers.workspaceId, ws), inArray(offers.status, ["sent", "viewed", "signed"])));
  if (bridgeConfigured() && (process.env.HRIS_BRIDGE_POLL ?? "on") !== "off") {
    for (const o of open) {
      if (!o.hrisOffer) continue;
      if (o.status === "signed" && o.handoffStatus !== "pending" && o.handoffStatus !== "created")
        continue;
      out.checked++;
      const r = await syncOne(db, ws, o);
      if (r.changed) out.updated++;
      if (r.unsupported) out.unsupported = true;
    }
  }
  // validity date passed
  const late = await db
    .select()
    .from(offers)
    .where(
      and(
        eq(offers.workspaceId, ws),
        inArray(offers.status, ["sent", "viewed"]),
        lt(offers.validUntil, now),
      ),
    );
  for (const o of late) {
    const r = await onClosed(db, ws, o, "expired", "timer");
    if (r.outcome === "applied") {
      out.expired++;
      if (o.hrisOffer) await pushVoid(db, o, "expired").catch(() => undefined);
    }
  }
  return out;
}

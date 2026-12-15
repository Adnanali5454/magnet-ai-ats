/**
 * Candidate portal v1 (plan 7.13). Everything here is scoped to the signed-in candidate: the e-mail in the portal session cookie is turned
 * into candidate ids, and every query filters by those ids. Candidates see their own offer and documents, never scores, notes, rejection
 * reasons, other candidates, or how the company decides. Stage names are shown as a few plain labels (portalStatus).
 */
import { and, asc, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import {
  applications,
  candidateIdentities,
  candidates,
  dataRequests,
  interviews,
  jobStages,
  jobs,
  offers,
  portalMessages,
} from "../db/schema";
import { audit, fire, type Actor } from "../ats/ctx";
import { blindIndex } from "../ats/pii";
import { openToken, scheduleLink } from "../interviews/token";
import { decryptComp, decryptLetter } from "../offers/comp";
import { candidateRespond, markViewed } from "../offers/service";
import { candidateDocumentList } from "../verification/documents";
import { onConsentWithdrawn } from "../verification/withdraw";
import {
  CONSENT_TEXT,
  VERIFICATION_PURPOSES,
  recordConsent,
  withdrawConsent,
  hasConsent,
} from "../verification/consent";
import { candidateSay, messageView } from "./messages";
import { portalStatus, OFFER_STATUS_LABELS, type OfferStatus } from "@/lib/offers";

export class PortalError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Candidate rows behind a portal e-mail. Several rows can exist (an old duplicate), so everything works on the set. */
export async function candidateIdsFor(
  db: Db,
  workspaceId: string,
  email: string,
): Promise<string[]> {
  const idx = blindIndex("email", email);
  const direct = await db
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, workspaceId),
        eq(candidates.emailIdx, idx),
        sql`${candidates.status} <> 'anonymised'`,
      ),
    );
  const alt = await db
    .select({ id: candidateIdentities.candidateId })
    .from(candidateIdentities)
    .where(
      and(
        eq(candidateIdentities.workspaceId, workspaceId),
        eq(candidateIdentities.kind, "email"),
        eq(candidateIdentities.valueIdx, idx),
      ),
    );
  return [...new Set([...direct.map((r) => r.id), ...alt.map((r) => r.id)])];
}

export interface PortalWho {
  db: Db;
  workspaceId: string;
  email: string;
  candidateIds: string[];
}

export async function portalWho(db: Db, workspaceId: string, email: string): Promise<PortalWho> {
  return { db, workspaceId, email, candidateIds: await candidateIdsFor(db, workspaceId, email) };
}
const none = (w: PortalWho) => w.candidateIds.length === 0;

export async function summary(w: PortalWho) {
  if (none(w))
    return {
      email: w.email,
      name: null,
      applications: [],
      unread_messages: 0,
      open_documents: 0,
      open_offers: 0,
    };
  const [c] = await w.db
    .select({ name: candidates.fullName })
    .from(candidates)
    .where(inArray(candidates.id, w.candidateIds))
    .limit(1);
  const rows = await w.db
    .select({
      id: applications.id,
      status: applications.status,
      appliedAt: applications.appliedAt,
      jobTitle: jobs.title,
      stageKind: jobStages.kind,
    })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .leftJoin(jobStages, eq(jobStages.id, applications.stageId))
    .where(
      and(
        inArray(applications.candidateId, w.candidateIds),
        eq(applications.workspaceId, w.workspaceId),
      ),
    )
    .orderBy(desc(applications.appliedAt));
  const ids = rows.map((r) => r.id);
  const unread = ids.length
    ? await w.db
        .select({ n: sql<number>`count(*)::int` })
        .from(portalMessages)
        .where(
          and(
            inArray(portalMessages.applicationId, ids),
            eq(portalMessages.direction, "to_candidate"),
            isNull(portalMessages.readAt),
          ),
        )
    : [{ n: 0 }];
  const docs = await candidateDocumentList(w.db, w.workspaceId, w.candidateIds[0]).then(
    async (first) => {
      const rest = await Promise.all(
        w.candidateIds.slice(1).map((id) => candidateDocumentList(w.db, w.workspaceId, id)),
      );
      return [...first, ...rest.flat()];
    },
  );
  const offerRows = ids.length
    ? await w.db
        .select({ status: offers.status })
        .from(offers)
        .where(and(inArray(offers.applicationId, ids), inArray(offers.status, ["sent", "viewed"])))
    : [];
  return {
    email: w.email,
    name: c?.name ?? null,
    applications: rows.map((r) => {
      const st = portalStatus(r.status, r.stageKind);
      return {
        id: r.id,
        job_title: r.jobTitle,
        status: st.key,
        status_label: st.label,
        applied_at: r.appliedAt.toISOString(),
      };
    }),
    unread_messages: unread[0]?.n ?? 0,
    open_documents: docs.filter((d) => d.status === "requested" || d.status === "rejected").length,
    open_offers: offerRows.length,
  };
}

export async function upcomingInterviews(w: PortalWho, now = new Date()) {
  if (none(w)) return { interviews: [] };
  const rows = await w.db
    .select({ i: interviews, jobTitle: jobs.title })
    .from(interviews)
    .innerJoin(jobs, eq(jobs.id, interviews.jobId))
    .where(
      and(
        inArray(interviews.candidateId, w.candidateIds),
        eq(interviews.status, "scheduled"),
        gt(interviews.startsAt, new Date(now.getTime() - 60 * 60 * 1000)),
      ),
    )
    .orderBy(asc(interviews.startsAt));
  return {
    interviews: rows.map(({ i, jobTitle }) => {
      const token = i.scheduleTokenEnc ? openToken(i.scheduleTokenEnc, i.id) : null;
      return {
        id: i.id,
        application_id: i.applicationId,
        job_title: jobTitle,
        title: i.title ?? "Interview",
        type: i.type,
        starts_at: i.startsAt?.toISOString() ?? null,
        ends_at: i.endsAt?.toISOString() ?? null,
        timezone: i.timezone,
        location: i.location,
        meeting_url: i.meetingUrl,
        manage_link: token ? scheduleLink(token) : null,
      };
    }),
  };
}

export async function documentsFor(w: PortalWho) {
  if (none(w)) return { documents: [] };
  const lists = await Promise.all(
    w.candidateIds.map((id) => candidateDocumentList(w.db, w.workspaceId, id)),
  );
  const flat = lists.flat();
  const jobsByApp = flat.length
    ? await w.db
        .select({ id: applications.id, title: jobs.title })
        .from(applications)
        .innerJoin(jobs, eq(jobs.id, applications.jobId))
        .where(inArray(applications.id, [...new Set(flat.map((d) => d.application_id))]))
    : [];
  const t = new Map(jobsByApp.map((j) => [j.id, j.title]));
  return { documents: flat.map((d) => ({ ...d, job_title: t.get(d.application_id) ?? "" })) };
}

async function ownApplication(w: PortalWho, applicationId: string) {
  if (none(w) || !/^[0-9a-f-]{36}$/i.test(applicationId))
    throw new PortalError(404, "We could not find that application");
  const [a] = await w.db
    .select({
      id: applications.id,
      candidateId: applications.candidateId,
      jobId: applications.jobId,
    })
    .from(applications)
    .where(
      and(
        eq(applications.id, applicationId),
        inArray(applications.candidateId, w.candidateIds),
        eq(applications.workspaceId, w.workspaceId),
      ),
    );
  if (!a) throw new PortalError(404, "We could not find that application");
  return a;
}

export async function messagesFor(w: PortalWho, applicationId: string) {
  const a = await ownApplication(w, applicationId);
  const rows = await w.db
    .select()
    .from(portalMessages)
    .where(eq(portalMessages.applicationId, a.id))
    .orderBy(asc(portalMessages.createdAt));
  await w.db
    .update(portalMessages)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(portalMessages.applicationId, a.id),
        eq(portalMessages.direction, "to_candidate"),
        isNull(portalMessages.readAt),
      ),
    );
  return { messages: rows.map(messageView) };
}

export async function sendMessage(w: PortalWho, applicationId: string, body: string) {
  const a = await ownApplication(w, applicationId);
  const [last] = await w.db
    .select({ at: portalMessages.createdAt })
    .from(portalMessages)
    .where(
      and(eq(portalMessages.applicationId, a.id), eq(portalMessages.direction, "from_candidate")),
    )
    .orderBy(desc(portalMessages.createdAt))
    .limit(1);
  if (last && Date.now() - last.at.getTime() < 2000)
    throw new PortalError(429, "Please wait a moment before sending another message");
  try {
    return messageView(await candidateSay(w.db, w.workspaceId, a, body));
  } catch (e) {
    if (e instanceof z.ZodError)
      throw new PortalError(400, "Write a message (up to 4000 characters)");
    throw e;
  }
}

// ---- offers ---------------------------------------------------------------------------------------------------------------------------

const VISIBLE: OfferStatus[] = ["sent", "viewed", "signed", "declined", "expired", "withdrawn"];

type OfferRow = typeof offers.$inferSelect;
function offerCard(o: OfferRow, jobTitle: string, detail: boolean) {
  const status = o.status as OfferStatus;
  const open = status === "sent" || status === "viewed";
  const base = {
    id: o.id,
    application_id: o.applicationId,
    job_title: jobTitle,
    status,
    status_label: OFFER_STATUS_LABELS[status],
    designation: o.designation,
    joining_date: o.joiningDate,
    valid_until: o.validUntil?.toISOString() ?? null,
    can_respond: open && (!o.validUntil || o.validUntil.getTime() > Date.now()),
    your_answer: o.candidateResponse,
    signing_url: open ? o.hrisSigningUrl : null,
    signed_at: o.signedAt?.toISOString() ?? null,
  };
  if (!detail) return base;
  // the candidate's own pay and letter
  return {
    ...base,
    department: o.department,
    location: o.location,
    reports_to: o.reportsTo,
    probation_months: o.probationMonths,
    notice_period_days: o.noticePeriodDays,
    compensation: decryptComp(o.id, o.compEnc),
    letter: decryptLetter(o.id, o.letterEnc),
  };
}

export async function offersFor(w: PortalWho) {
  if (none(w)) return { offers: [] };
  const rows = await w.db
    .select({ o: offers, jobTitle: jobs.title })
    .from(offers)
    .innerJoin(jobs, eq(jobs.id, offers.jobId))
    .where(
      and(
        inArray(offers.candidateId, w.candidateIds),
        eq(offers.workspaceId, w.workspaceId),
        inArray(offers.status, VISIBLE),
      ),
    )
    .orderBy(desc(offers.createdAt));
  return { offers: rows.map((r) => offerCard(r.o, r.jobTitle, false)) };
}

async function ownOffer(w: PortalWho, id: string) {
  if (none(w) || !/^[0-9a-f-]{36}$/i.test(id))
    throw new PortalError(404, "We could not find that offer");
  const [r] = await w.db
    .select({ o: offers, jobTitle: jobs.title })
    .from(offers)
    .innerJoin(jobs, eq(jobs.id, offers.jobId))
    .where(
      and(
        eq(offers.id, id),
        inArray(offers.candidateId, w.candidateIds),
        eq(offers.workspaceId, w.workspaceId),
        inArray(offers.status, VISIBLE),
      ),
    );
  if (!r) throw new PortalError(404, "We could not find that offer");
  return r;
}

export async function offerDetail(w: PortalWho, id: string) {
  const r = await ownOffer(w, id);
  if (await markViewed(w.db, w.workspaceId, r.o, "candidate (portal)")) {
    const [fresh] = await w.db.select().from(offers).where(eq(offers.id, r.o.id));
    return offerCard(fresh, r.jobTitle, true);
  }
  return offerCard(r.o, r.jobTitle, true);
}

export async function respondToOffer(
  w: PortalWho,
  id: string,
  action: "accept" | "decline" | "counter",
  note: string,
) {
  const r = await ownOffer(w, id);
  try {
    const fresh = await candidateRespond(w.db, w.workspaceId, r.o.id, action, note);
    return offerCard(fresh, r.jobTitle, true);
  } catch (e) {
    if (
      e instanceof Error &&
      "status" in e &&
      typeof (e as { status: unknown }).status === "number"
    )
      throw new PortalError((e as { status: number }).status, e.message);
    throw e;
  }
}

// ---- consents and my data -------------------------------------------------------------------------------------------------------------

export async function consentsFor(w: PortalWho) {
  if (none(w)) return { consents: [] };
  const out = [];
  for (const purpose of VERIFICATION_PURPOSES) {
    if (purpose === "digilocker") continue; // not offered until DigiLocker is built
    let given = false;
    for (const id of w.candidateIds) if (await hasConsent(w.db, id, purpose)) given = true;
    out.push({ purpose, given, text: CONSENT_TEXT[purpose].text });
  }
  return { consents: out };
}

export async function setConsent(w: PortalWho, purpose: string, given: boolean) {
  if (none(w)) throw new PortalError(404, "We could not find your profile");
  if (!(["verification", "background_check"] as string[]).includes(purpose))
    throw new PortalError(400, "Unknown choice");
  const p = purpose as "verification" | "background_check";
  for (const id of w.candidateIds) {
    if (given) await recordConsent(w.db, w.workspaceId, id, p, "portal");
    else {
      await withdrawConsent(w.db, id, p);
      await onConsentWithdrawn(w.db, w.workspaceId, id, p);
    }
  }
  await audit(
    { db: w.db, workspaceId: w.workspaceId, userId: null, label: "candidate (portal)" } as Actor,
    given ? "consent.given" : "consent.withdrawn",
    "candidate",
    w.candidateIds[0],
    undefined,
    { purpose },
  );
  return consentsFor(w);
}

export const DATA_REQUEST_DAYS = 30;
export const DataRequestInput = z.object({
  kind: z.enum(["access", "correct", "erase"]),
  note: z.string().trim().max(1000).optional(),
});

/** "My data" v1: what we hold, in words, and a request queue that HR works through. Download and delete are done by HR for now (stub). */
export async function myData(w: PortalWho) {
  if (none(w)) return { holds: [], requests: [] };
  const [apps] = await w.db
    .select({ n: sql<number>`count(*)::int` })
    .from(applications)
    .where(inArray(applications.candidateId, w.candidateIds));
  const docs = (await documentsFor(w)).documents.filter((d) => d.status !== "requested").length;
  const msgs = await w.db
    .select({ n: sql<number>`count(*)::int` })
    .from(portalMessages)
    .where(inArray(portalMessages.candidateId, w.candidateIds));
  const reqs = await w.db
    .select()
    .from(dataRequests)
    .where(
      and(
        inArray(dataRequests.candidateId, w.candidateIds),
        eq(dataRequests.workspaceId, w.workspaceId),
      ),
    )
    .orderBy(desc(dataRequests.createdAt));
  return {
    holds: [
      { what: "Your profile (name, contact details, résumé)", count: w.candidateIds.length },
      { what: "Your applications", count: apps?.n ?? 0 },
      { what: "Documents you uploaded", count: docs },
      { what: "Messages with the hiring team", count: msgs[0]?.n ?? 0 },
    ],
    retention:
      "We keep inactive candidate data for 5 years, then make it anonymous. We warn you first.",
    requests: reqs.map((r) => ({
      id: r.id,
      kind: r.kind,
      status: r.status,
      due_at: r.dueAt.toISOString(),
      created_at: r.createdAt.toISOString(),
    })),
    how: "Ask for a copy, a correction or deletion below. The HR team answers within 30 days.",
  };
}

export async function requestMyData(w: PortalWho, input: z.input<typeof DataRequestInput>) {
  if (none(w)) throw new PortalError(404, "We could not find your profile");
  const p = DataRequestInput.safeParse(input);
  if (!p.success) throw new PortalError(400, "Choose what you need");
  const [open] = await w.db
    .select({ id: dataRequests.id })
    .from(dataRequests)
    .where(
      and(
        inArray(dataRequests.candidateId, w.candidateIds),
        eq(dataRequests.kind, p.data.kind),
        eq(dataRequests.status, "open"),
      ),
    );
  if (open) return { id: open.id, already_open: true };
  const [r] = await w.db
    .insert(dataRequests)
    .values({
      workspaceId: w.workspaceId,
      candidateId: w.candidateIds[0],
      kind: p.data.kind,
      note: p.data.note ?? null,
      dueAt: new Date(Date.now() + DATA_REQUEST_DAYS * 86_400_000),
    })
    .returning();
  await audit(
    { db: w.db, workspaceId: w.workspaceId, userId: null, label: "candidate (portal)" } as Actor,
    "data_request.created",
    "candidate",
    w.candidateIds[0],
    undefined,
    { kind: p.data.kind, request_id: r.id },
  );
  await fire({ db: w.db, workspaceId: w.workspaceId } as Actor, "portal.data_request", {
    candidate_id: w.candidateIds[0],
    request_id: r.id,
    kind: p.data.kind,
  });
  return { id: r.id, already_open: false, due_at: r.dueAt.toISOString() };
}

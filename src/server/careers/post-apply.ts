/**
 * What happens after an application from the careers site exists (called by the intake pipeline):
 *   - attribution row (channel, campaign, referrer), tracked link apply counter
 *   - knock-out questions checked on the server: the application is only FLAGGED for a person (knocked_out), never rejected, and the
 *     candidate is never told pass or fail
 *   - consent records for "future jobs" and "WhatsApp / SMS" (only when ticked), "this job" for a person already in Magnet
 *   - confirmation message through the candidate messaging abstraction
 * Never throws: the application is already saved, so a problem here is logged and the candidate still gets their confirmation page.
 */
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  applicationAttribution,
  applicationEvents,
  applications,
  consents,
  jobs,
  trackedLinks,
} from "../db/schema";
import { log } from "../log";
import { sendCandidateMessage } from "../messaging/candidate-message";
import type { CareersExtra } from "../intake/pipeline";
import { ensureConsentTexts } from "./consent";
import { ensureSource } from "./links";
import { siteConfig } from "./site";
import { isCampaign, isChannelKey } from "@/lib/careers";

type Attribution = NonNullable<CareersExtra["attribution"]>;

/** Turn the untrusted src / cmp / tl values into a source id and a tracked link, or the careers site default. */
export async function resolveAttribution(
  db: Db,
  workspaceId: string,
  a: Attribution,
  fallbackSourceKey: string,
) {
  const key = a.source && isChannelKey(a.source) ? a.source : fallbackSourceKey;
  const src =
    (await ensureSource(db, workspaceId, key)) ??
    (await ensureSource(db, workspaceId, "careers_site"));
  let link: typeof trackedLinks.$inferSelect | undefined;
  if (a.trackedLink && /^[a-z0-9]{8}$/.test(a.trackedLink)) {
    [link] = await db
      .select()
      .from(trackedLinks)
      .where(and(eq(trackedLinks.code, a.trackedLink), eq(trackedLinks.workspaceId, workspaceId)));
  }
  return {
    sourceId: src?.id ?? null,
    trackedLinkId: link?.id ?? null,
    sourceKey: src?.key ?? key,
    campaign: a.campaign && isCampaign(a.campaign) ? a.campaign : (link?.campaign ?? null),
  };
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

export async function afterCareersApplication(
  db: Db,
  item: { id: string; workspaceId: string; rowData: unknown },
  ctx: { applicationId: string; candidateId: string; existingPerson: boolean },
) {
  const c = ((item.rowData as { careers?: CareersExtra })?.careers ?? {}) as CareersExtra;
  try {
    const [app] = await db
      .select()
      .from(applications)
      .where(eq(applications.id, ctx.applicationId));
    if (!app) return;
    const [job] = await db.select().from(jobs).where(eq(jobs.id, app.jobId));

    // 1. attribution and the link's apply counter
    const att = await resolveAttribution(db, item.workspaceId, c.attribution ?? {}, "careers_site");
    await db
      .insert(applicationAttribution)
      .values({
        workspaceId: item.workspaceId,
        applicationId: app.id,
        trackedLinkId: att.trackedLinkId,
        sourceKey: att.sourceKey,
        campaign: att.campaign,
        referrer: (c.attribution?.referrer ?? "").slice(0, 200) || null,
      })
      .onConflictDoNothing();
    if (att.trackedLinkId)
      await db
        .update(trackedLinks)
        .set({ applies: sql`${trackedLinks.applies} + 1` })
        .where(eq(trackedLinks.id, att.trackedLinkId));

    // 2. knock-out questions: flag only. Captured material (mail, lead ads, WhatsApp) has no answers to the job's questions.
    const qs = c.captured
      ? []
      : ((Array.isArray(job?.screeningQuestions) ? job.screeningQuestions : []) as {
          id?: string;
          question?: string;
          knockoutExpected?: string;
        }[]);
    const failed: string[] = [];
    qs.forEach((q, n) => {
      if (!q.knockoutExpected) return;
      const id = q.id ?? `q${n + 1}`;
      const a = (c.answers ?? []).find((x) => x.id === id);
      if (!a || norm(a.answer) !== norm(q.knockoutExpected)) failed.push(id);
    });
    if (failed.length) {
      await db.update(applications).set({ knockedOut: true }).where(eq(applications.id, app.id));
      await db.insert(applicationEvents).values({
        workspaceId: item.workspaceId,
        candidateId: ctx.candidateId,
        applicationId: app.id,
        jobId: app.jobId,
        type: "knockout_flagged",
        actorLabel: "careers site",
        data: {
          question_ids: failed,
          note: "Flagged for a person to look at. Nothing was rejected.",
        },
      });
    }

    // 3. consents (the pipeline already stored "this job" for a new person)
    await ensureConsentTexts(db, item.workspaceId);
    for (const cs of c.consents ?? []) {
      if (cs.purpose === "processing" && !ctx.existingPerson) continue;
      await db.insert(consents).values({
        workspaceId: item.workspaceId,
        candidateId: ctx.candidateId,
        purpose: cs.purpose,
        channel: "careers_site",
        given: true,
        givenAt: new Date(),
        textVersion: cs.version,
        source: job?.code ?? null,
      });
    }

    // 4. confirmation
    const site = await siteConfig(db, item.workspaceId);
    const first = (c.name ?? "").split(/\s+/)[0] || "there";
    const body = `Hi ${first}, thanks for applying for ${job?.title ?? "the job"} at ${site.companyName}. We have your application. A person will look at it and we will be in touch. You do not need to do anything else.`;
    if (c.email)
      await sendCandidateMessage({
        workspaceId: item.workspaceId,
        candidateId: ctx.candidateId,
        channel: "email",
        to: c.email,
        subject: `We got your application: ${job?.title ?? ""}`.trim(),
        body,
        template: "application_received",
      }).catch((e) => log.warn("confirmation email failed", { error: String(e) }));
    if (c.phone && (c.consents ?? []).some((x) => x.purpose === "whatsapp"))
      await sendCandidateMessage({
        workspaceId: item.workspaceId,
        candidateId: ctx.candidateId,
        channel: "whatsapp",
        to: c.phone,
        body,
        template: "application_received",
      }).catch((e) => log.warn("confirmation whatsapp failed", { error: String(e) }));
  } catch (e) {
    log.warn("careers post-apply step failed", {
      error: e instanceof Error ? e.message : String(e),
    });
  }
}

/** One way to turn captured material into an application: intake's submitApplication with the channel's source, campaign and consent. */
import { LINK_CHANNELS } from "@/lib/careers";
import { getDb } from "../db/client";
import { submitApplication, type SubmitApplicationInput } from "../intake/ingest";
import { ensureCaptureSource, SOURCE_FOR, withPersonLock, type Channel } from "./common";

export interface CaptureSubmit {
  workspaceId: string;
  channel: Channel;
  externalId: string;
  jobId?: string | null;
  poolId?: string | null;
  resume?: SubmitApplicationInput["resume"];
  fields?: SubmitApplicationInput["fields"];
  coverNote?: string;
  answers?: SubmitApplicationInput["answers"];
  campaign?: string | null;
  /** a known channel key (linkedin, naukri ...) to count the application under, when the capture knows better than the capture channel */
  attributionSource?: string | null;
  referrer?: string | null;
  submittedBy?: string | null;
  /** short label of the consent basis stored with the record, for example "meta_lead_ad" */
  consentChannel: string;
  consentVersion: string;
  /** part of the idempotency key when one event holds several files */
  part?: string;
  processNow?: boolean;
  /**
   * The sender's identity is not proven (a mail without dmarc=pass). Intake will not attach this to an existing person by e-mail;
   * it opens a pending review item for a human instead.
   */
  unverifiedIdentity?: boolean;
  /**
   * WhatsApp only: the id of the consent prompt draft that was SENT to this number before the file arrived. Consent is recorded only
   * after the prompt was answered; without this proof a WhatsApp submit is refused.
   */
  consentProof?: string;
}

/**
 * Never throws for candidate data. The source is created on first use. Campaign and referrer reach the attribution row; knock-out
 * questions are not evaluated (the answers of a lead form are not the job's screening questions), and no message is sent.
 */
export async function submitCaptured(i: CaptureSubmit) {
  const db = getDb();
  if (i.channel === "whatsapp" && !i.consentProof)
    throw new Error("A WhatsApp application needs a sent consent prompt as proof of consent");
  await ensureCaptureSource(db, i.workspaceId, i.channel);
  const src = SOURCE_FOR[i.channel].key;
  return withPersonLock(i.workspaceId, [i.fields?.email, i.fields?.phone?.replace(/\D/g, "")], () =>
    submitApplication({
      workspaceId: i.workspaceId,
      submittedBy: i.submittedBy ?? null,
      sourceKey: src,
      jobId: i.jobId ?? null,
      poolId: i.poolId ?? null,
      resume: i.resume ?? null,
      fields: i.fields,
      coverNote: i.coverNote,
      answers: i.answers,
      consent: { given: true, channel: i.consentChannel, textVersion: i.consentVersion },
      idempotencyKey: `${i.channel}:${i.externalId}${i.part ? `:${i.part}` : ""}`,
      processNow: i.processNow ?? true,
      careers: {
        captured: true,
        ...(i.unverifiedIdentity ? { unverifiedIdentity: true } : {}),
        attribution: {
          source:
            i.attributionSource && LINK_CHANNELS.some((c) => c.key === i.attributionSource)
              ? i.attributionSource
              : src,
          campaign: i.campaign ?? undefined,
          referrer: i.referrer ?? undefined,
        },
      },
    }),
  );
}

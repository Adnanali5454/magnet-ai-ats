/**
 * Every job the system knows. Both the web process (validates and enqueues) and the worker (runs) import this file.
 * To add a job: create jobs/<name>.ts exporting a `defineJob(...)` and add one line below.
 */
import { registerJob } from "../registry";
import { dailyDigest } from "./daily-digest";
import { atsSlaNudges } from "./ats";
import {
  assessmentsCloseExpired,
  assessmentsGradeAttempt,
  assessmentsPurgeSnapshots,
  assessmentsReminders,
} from "./assessments";
import {
  offersApprovalReminders,
  offersReconcile,
  verificationChase,
  verificationPollBackground,
  verificationRescanDocuments,
} from "./offers";
import {
  captureLinkedinPoll,
  captureMailboxPoll,
  captureMetaBackfill,
  captureMetaHealth,
  captureProcessEvent,
  capturePurgePayloads,
  captureSheetsSync,
  captureSweep,
} from "./capture";
import { automationsRun, automationsTick } from "./automations";
import { healthSweep } from "./health-sweep";
import { intakeProcessItem } from "./intake";
import { connectorHealth, integrationLogsPurge, webhookOutbox } from "./integrations";
import { retentionPurge } from "./retention-purge";
import { screeningFairnessReport, screeningScoreApplication, screeningScoreNew } from "./screening";
import { interviewsMessage, interviewsSweep } from "./interviews";
import { transcriptsInsights, transcriptsSweep } from "./transcripts";
import { formsPurgePartials, formsRecovery, formsRescanFiles } from "./forms";
import { commsDispatch, commsSequences } from "./comms";
import { campusSweep, prescreenExpire } from "./campus";
import { chatPurgeJob, searchEmbedBackfill, searchEmbedCandidate } from "./search";

let done = false;
export function registerBuiltinJobs(): void {
  if (done) return;
  for (const j of [
    healthSweep,
    retentionPurge,
    dailyDigest,
    connectorHealth,
    webhookOutbox,
    atsSlaNudges,
    intakeProcessItem,
    screeningScoreApplication,
    screeningScoreNew,
    screeningFairnessReport,
    searchEmbedCandidate,
    searchEmbedBackfill,
    chatPurgeJob,
    interviewsMessage,
    interviewsSweep,
    assessmentsGradeAttempt,
    assessmentsCloseExpired,
    assessmentsReminders,
    assessmentsPurgeSnapshots,
    transcriptsSweep,
    transcriptsInsights,
    offersReconcile,
    offersApprovalReminders,
    verificationChase,
    verificationPollBackground,
    verificationRescanDocuments,
    formsRecovery,
    formsPurgePartials,
    formsRescanFiles,
    captureProcessEvent,
    captureSweep,
    integrationLogsPurge,
    captureMailboxPoll,
    captureMetaBackfill,
    captureMetaHealth,
    captureLinkedinPoll,
    captureSheetsSync,
    capturePurgePayloads,
    automationsRun,
    automationsTick,
    commsDispatch,
    commsSequences,
    campusSweep,
    prescreenExpire,
  ])
    registerJob(j);
  done = true;
}

/** Types the pages use, taken from the server so they cannot drift. Type-only imports: nothing server side reaches the browser. */
import type { getJob, listJobs } from "@/server/ats/jobs";
import type { getCandidate, listCandidates } from "@/server/ats/candidates";
import type { AppCard, pipelineForJob } from "@/server/ats/applications";
import type { aiPanel } from "@/server/ats/ai-panel";
import type { get as getRequisition } from "@/server/ats/requisitions";
import type { listNotes, listTasks, listPools, listTags, HomeNumbers } from "@/server/ats/crm";
import type { applicationTimeline } from "@/server/ats/applications";

type R<F extends (...a: never[]) => Promise<unknown>> = Awaited<ReturnType<F>>;
export type JobDetail = R<typeof getJob>;
export type JobRow = R<typeof listJobs>[number];
export type CandidateDetail = R<typeof getCandidate>;
export type CandidateRow = R<typeof listCandidates>["data"][number];
export type Pipeline = R<typeof pipelineForJob>;
export type Card = AppCard;
export type AiPanel = R<typeof aiPanel>;
export type Requisition = R<typeof getRequisition>;
export type Note = R<typeof listNotes>[number];
export type TaskRow = R<typeof listTasks>[number];
export type Pool = R<typeof listPools>[number];
export type TagRow = R<typeof listTags>[number];
export type TimelineEvent = R<typeof applicationTimeline>[number];
export type Home = HomeNumbers & { offersWaiting: number };
export interface Reason {
  id: string;
  key: string;
  label: string;
  kind: string;
}
export interface StaffUser {
  id: string;
  email: string;
  name: string;
  active: boolean;
  roles: string[];
}

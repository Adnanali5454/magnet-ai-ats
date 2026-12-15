/** Shapes returned by the interviews API (rest/routes-interviews.ts), as the web app uses them. Type-only imports from the server. */
import type { getInterview, listInterviews, computeSlots } from "@/server/interviews/service";
import type { getPanelKit, getDebrief } from "@/server/interviews/kit";
import type { getMyScorecard, listScorecards } from "@/server/interviews/scorecards";
import type { driveBoard, listDrives } from "@/server/interviews/drives";
import type { getAvailability, listInterviewers } from "@/server/interviews/availability";
import type { interviewerAnalytics } from "@/server/interviews/analytics";

type R<F extends (...a: never[]) => Promise<unknown>> = Awaited<ReturnType<F>>;
export type InterviewRow = R<typeof listInterviews>[number];
export type InterviewDetail = R<typeof getInterview>;
export type SlotsResult = R<typeof computeSlots>;
export type PanelKit = R<typeof getPanelKit>;
export type Debrief = R<typeof getDebrief>;
export type MyScorecard = R<typeof getMyScorecard>;
export type ScorecardList = R<typeof listScorecards>;
export type DriveBoard = R<typeof driveBoard>;
export type DriveRow = R<typeof listDrives>[number];
export type Availability = R<typeof getAvailability>;
export type InterviewerRow = R<typeof listInterviewers>[number];
export type InterviewerStats = R<typeof interviewerAnalytics>;

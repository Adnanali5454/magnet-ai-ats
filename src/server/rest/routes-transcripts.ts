/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Phase 3 part B resources: transcripts, recording consent, AI interview insights, the AI draft scorecard, transcript search.
 * Thin: validation here, rules in src/server/transcripts. Docs: docs/TRANSCRIPTS.md, docs/mcp-tools/transcripts.md.
 * Roles: transcripts.view (Admin, Recruiter, Hiring Manager, Interviewer on their own interviews), transcripts.manage (Admin, Recruiter, Hiring Manager).
 */
import { z } from "zod";
import { actorFromAuth } from "../ats/actor";
import type { Actor } from "../ats/ctx";
import { StaffConsentInput, recordStaffConsent } from "../transcripts/consent";
import { UploadInput, fetchNow, uploadRecording } from "../transcripts/fetch";
import { generateInsights } from "../transcripts/insights";
import {
  SearchInput,
  SpeakerMapInput,
  deleteTranscript,
  getInsights,
  getTranscriptView,
  searchTranscripts,
  setDraftStatus,
  setSpeakerMap,
  sourceStatus,
} from "../transcripts/read";
import { defineRoute, type RouteContext } from "./router";

const Obj = z.record(z.string(), z.unknown());
const isSession = (ctx: RouteContext<any, any>) => ctx.auth.keyId.startsWith("session");
const actor = (ctx: RouteContext<any, any>): Actor =>
  actorFromAuth(
    ctx.db,
    ctx.auth,
    isSession(ctx) ? "web" : "api",
    ctx.request.headers.get("x-forwarded-for")?.split(",")[0]?.trim(),
  );
type Def = Parameters<typeof defineRoute>[0];
const r = (
  d: Omit<Def, "handler" | "response" | "tag"> & {
    handler: (a: Actor, ctx: RouteContext<any, any>) => Promise<any>;
  },
) =>
  defineRoute({
    ...d,
    tag: "Transcripts",
    response: Obj,
    async handler(ctx) {
      return { data: await d.handler(actor(ctx), ctx) };
    },
  } as Def);
const dry = z.object({ dry_run: z.boolean().default(false) }).default({ dry_run: false });

r({
  method: "GET",
  path: "/interviews/{id}/transcript",
  operationId: "getTranscript",
  summary:
    "The transcript with speaker labels, key moment highlights, consent state and what is still pending. Every read is audited; blind mode applies",
  scope: "read",
  handler: (a, c) => getTranscriptView(a, c.params.id),
});
r({
  method: "GET",
  path: "/interviews/{id}/insights",
  operationId: "getInterviewInsights",
  summary:
    "AI notes: summary, key moments, evidence per criterion, talk time, question coverage, candidate questions, red flags to follow up, and the AI DRAFT scorecard (separate from human scorecards)",
  scope: "read",
  handler: (a, c) => getInsights(a, c.params.id),
});
r({
  method: "POST",
  path: "/interviews/{id}/transcript/fetch",
  operationId: "fetchTranscript",
  summary:
    "Ask the meeting provider (Meet, Teams, LMS) for the transcript now. Refused without the candidate's recording consent",
  scope: "write",
  body: z
    .object({
      source: z.enum(["meet", "teams", "lms"]).optional(),
      dry_run: z.boolean().default(false),
    })
    .default({ dry_run: false }),
  handler: (a, c) => fetchNow(a, c.params.id, c.body.source, c.body.dry_run),
});
r({
  method: "POST",
  path: "/interviews/{id}/transcript/upload",
  operationId: "uploadRecording",
  summary:
    "Upload audio or video of a phone interview (base64, up to 25 MB). Speech to text makes the transcript; the file is not kept. Needs recording consent",
  scope: "write",
  body: UploadInput,
  handler: (a, c) => uploadRecording(a, c.params.id, c.body),
});
r({
  method: "POST",
  path: "/interviews/{id}/insights/generate",
  operationId: "generateInsights",
  summary:
    "Write (or rewrite) the AI insights and the AI draft scorecard from the transcript. dry_run says what would be read",
  scope: "write",
  body: dry,
  handler: (a, c) => generateInsights(a, c.params.id, { dryRun: c.body.dry_run }),
});
r({
  method: "POST",
  path: "/interviews/{id}/recording-consent",
  operationId: "recordConsent",
  summary:
    "Phone interviews: record what the candidate said about recording (with your evidence note). A no deletes any recording data",
  scope: "write",
  body: StaffConsentInput,
  handler: (a, c) => recordStaffConsent(a, c.params.id, c.body),
});
r({
  method: "PUT",
  path: "/transcripts/{id}/speakers",
  operationId: "setSpeakers",
  summary:
    "Say who is the interviewer, the candidate or other for each speaker label; talk time follows",
  scope: "write",
  body: SpeakerMapInput,
  handler: (a, c) => setSpeakerMap(a, c.params.id, c.body),
});
r({
  method: "POST",
  path: "/transcripts/{id}/delete",
  operationId: "deleteTranscript",
  summary:
    "Delete a transcript with its search index, AI insights and AI draft. Human scorecards stay",
  scope: "write",
  body: dry,
  handler: (a, c) => deleteTranscript(a, c.params.id, c.body.dry_run),
});
r({
  method: "POST",
  path: "/scorecard-drafts/{id}/status",
  operationId: "setDraftStatus",
  summary:
    "Mark an AI draft as used (copied into your own scorecard) or dismissed. It never becomes a score by itself",
  scope: "write",
  body: z.object({ status: z.enum(["used", "dismissed"]), dry_run: z.boolean().default(false) }),
  handler: (a, c) => setDraftStatus(a, c.params.id, c.body.status, c.body.dry_run),
});
r({
  method: "GET",
  path: "/transcripts/search",
  operationId: "searchTranscripts",
  summary:
    "Search what candidates said across all interview transcripts you may read (keyword plus meaning)",
  scope: "read",
  query: z.object({
    q: SearchInput.shape.q,
    mode: SearchInput.shape.mode.optional(),
    job_id: z.string().uuid().optional(),
    limit: z.coerce.number().int().min(1).max(30).default(10),
  }),
  handler: (a, c) => searchTranscripts(a, c.query),
});
r({
  method: "GET",
  path: "/transcripts/sources",
  operationId: "transcriptSources",
  summary: "Which transcript sources are switched on, and the speech to text provider for uploads",
  scope: "read",
  handler: (a) => sourceStatus(a),
});

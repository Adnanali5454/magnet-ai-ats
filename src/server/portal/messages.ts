/** The portal message thread of one application, and the e-mail nudge that tells a candidate something is waiting. No pay in any message. */
import { parseIn } from "../offers/parse";
import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { applications, portalMessages } from "../db/schema";
import { E, audit, fire, need, uuidOr404, type Actor } from "../ats/ctx";
import { applicationScope } from "../ats/access";
import { appUrl } from "../env";
import { sendCandidateMessage } from "../messaging/candidate-message";
import { candidateContact } from "../offers/common";

export const MessageInput = z.object({ body: z.string().trim().min(1).max(4000) });

/** Adds a message from the company to the candidate and (best effort) emails a short nudge with the portal link. */
export async function sayToCandidate(
  db: Db,
  workspaceId: string,
  app: { id: string; candidateId: string },
  body: string,
  author: { userId: string | null; label: string },
  opts: { email?: { subject: string; template: string } | false } = {},
) {
  const [m] = await db
    .insert(portalMessages)
    .values({
      workspaceId,
      applicationId: app.id,
      candidateId: app.candidateId,
      direction: "to_candidate",
      body: body.slice(0, 4000),
      authorUserId: author.userId,
      authorLabel: author.label,
    })
    .returning();
  if (opts.email !== false) {
    const c = await candidateContact(db, app.candidateId);
    if (c?.email) {
      try {
        await sendCandidateMessage({
          workspaceId,
          candidateId: app.candidateId,
          channel: "email",
          to: c.email,
          subject: opts.email?.subject ?? "A message about your application",
          template: opts.email?.template ?? "portal_message",
          body: `Hello ${c.name.split(" ")[0]},\n\nYou have a new message about your application. Open your Magnet page to read it:\n${appUrl()}/me\n\nNo password needed: we send you a sign-in link.`,
        });
      } catch {
        /* the portal row is the record; a failed email never blocks the action */
      }
    }
  }
  return m;
}

async function appFor(actor: Actor, applicationId: string) {
  const [a] = await actor.db
    .select({
      id: applications.id,
      candidateId: applications.candidateId,
      jobId: applications.jobId,
    })
    .from(applications)
    .where(
      and(
        eq(applications.id, uuidOr404(applicationId, "application")),
        eq(applications.workspaceId, actor.workspaceId),
        applicationScope(actor, "applications"),
      ),
    );
  if (!a) throw E.notFound("No such application");
  return a;
}

const view = (m: typeof portalMessages.$inferSelect) => ({
  id: m.id,
  direction: m.direction,
  body: m.body,
  author: m.direction === "to_candidate" ? (m.authorLabel ?? "Hiring team") : "Candidate",
  read: !!m.readAt,
  at: m.createdAt.toISOString(),
});

export async function staffThread(actor: Actor, applicationId: string) {
  need(actor, "portal.message");
  const a = await appFor(actor, applicationId);
  const rows = await actor.db
    .select()
    .from(portalMessages)
    .where(eq(portalMessages.applicationId, a.id))
    .orderBy(asc(portalMessages.createdAt));
  // staff opening the thread reads the candidate's messages
  await actor.db
    .update(portalMessages)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(portalMessages.applicationId, a.id),
        eq(portalMessages.direction, "from_candidate"),
        isNull(portalMessages.readAt),
      ),
    );
  return { messages: rows.map(view) };
}

export async function staffSay(
  actor: Actor,
  applicationId: string,
  input: z.input<typeof MessageInput>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "portal.message");
  const { body } = parseIn(MessageInput, input);
  const a = await appFor(actor, applicationId);
  if (opts.dryRun)
    return {
      dry_run: true,
      would: "Post this message in the candidate's portal and email a nudge",
      length: body.length,
    };
  const m = await sayToCandidate(actor.db, actor.workspaceId, a, body, {
    userId: actor.userId,
    label: actor.name || "Hiring team",
  });
  await audit(actor, "portal.message_sent", "application", a.id, undefined, { message_id: m.id });
  return view(m);
}

export async function candidateSay(
  db: Db,
  workspaceId: string,
  app: { id: string; candidateId: string; jobId: string },
  bodyIn: string,
) {
  const { body } = MessageInput.parse({ body: bodyIn });
  const [m] = await db
    .insert(portalMessages)
    .values({
      workspaceId,
      applicationId: app.id,
      candidateId: app.candidateId,
      direction: "from_candidate",
      body,
      authorLabel: "Candidate",
    })
    .returning();
  await fire({ db, workspaceId } as Actor, "portal.message_received", {
    application_id: app.id,
    candidate_id: app.candidateId,
    job_id: app.jobId,
    message_id: m.id,
  });
  return m;
}

export { view as messageView };

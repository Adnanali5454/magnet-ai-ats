/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * The TPO portal (plan 7.16): the college's placement officer opens a magic link (no Magnet account), sees the drives of THEIR college only,
 * uploads or approves the student list, and sees shortlists and results for their students only after a person published them.
 * Every function takes the link token and derives the college from it: there is no college id from the caller to trust or to get wrong.
 */
import { randomBytes } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { AtsError, E, audit, fire, need, uuidOr404, type Actor } from "../ats/ctx";
import { blindIndex, decField, normalizeEmail } from "../ats/pii";
import type { Db } from "../db/client";
import { campusDrives, campusStudents, collegeContacts, colleges, tpoLinks } from "../db/schema";
import { appUrl } from "../env";
import { hit } from "../careers/guards";
import { log } from "../log";
import { sendCandidateMessage } from "../messaging/candidate-message";
import { STATUS_LABEL, campusSystemActor, iso, loadCollege, refOf, sha } from "./common";
import { StudentRow, approveIn, enrolStudent } from "./students";

export const TPO_LINK_DAYS = 14;
export const tpoLink = (token: string) => `${appUrl()}/tpo/${token}`;
const aadContact = (id: string, f: string) => `college_contact:${id}:${f}`;
const bad = () =>
  new AtsError(404, "not_found", "This link is not valid or has expired. Ask for a new one.");

/* --------------------------------------------------------------- staff side */

export async function issueTpoLink(
  actor: Actor,
  contactId: string,
  opts: { days?: number; dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  const [k] = await actor.db
    .select()
    .from(collegeContacts)
    .where(
      and(
        eq(collegeContacts.id, uuidOr404(contactId, "contact")),
        eq(collegeContacts.workspaceId, actor.workspaceId),
      ),
    );
  if (!k || !k.active) throw E.notFound("No such contact");
  const days = Math.min(Math.max(opts.days ?? TPO_LINK_DAYS, 1), 60);
  if (opts.dryRun)
    return { dry_run: true, would: `make a link for ${k.name} valid for ${days} days` };
  const token = randomBytes(32).toString("base64url");
  const [l] = await actor.db
    .insert(tpoLinks)
    .values({
      workspaceId: actor.workspaceId,
      collegeId: k.collegeId,
      contactId: k.id,
      tokenHash: sha(token),
      expiresAt: new Date(Date.now() + days * 86_400_000),
      createdBy: actor.userId,
    })
    .returning();
  await audit(actor, "tpo.link_created", "college", k.collegeId, undefined, {
    contact_id: k.id,
    link_id: l.id,
    days,
  });
  await fire(actor, "tpo.link_created", { college_id: k.collegeId, contact_id: k.id });
  return {
    dry_run: false,
    link_id: l.id,
    link: tpoLink(token),
    expires_at: l.expiresAt.toISOString(),
    note: "Shown once. Send it to the placement officer, or let them ask for a new one with their email on the portal page.",
  };
}

export async function revokeTpoLinks(
  actor: Actor,
  contactId: string,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  const [k] = await actor.db
    .select()
    .from(collegeContacts)
    .where(
      and(
        eq(collegeContacts.id, uuidOr404(contactId, "contact")),
        eq(collegeContacts.workspaceId, actor.workspaceId),
      ),
    );
  if (!k) throw E.notFound("No such contact");
  if (opts.dryRun) return { dry_run: true, would: "revoke every open link of this person" };
  const r = await actor.db
    .update(tpoLinks)
    .set({ revokedAt: new Date() })
    .where(and(eq(tpoLinks.contactId, k.id), sql`${tpoLinks.revokedAt} is null`))
    .returning({ id: tpoLinks.id });
  await audit(actor, "tpo.links_revoked", "college", k.collegeId, undefined, {
    contact_id: k.id,
    count: r.length,
  });
  return { dry_run: false, revoked: r.length };
}

export async function listTpoLinks(actor: Actor, collegeId: string) {
  need(actor, "campus.view");
  const c = await loadCollege(actor, collegeId);
  const rows = await actor.db
    .select()
    .from(tpoLinks)
    .where(eq(tpoLinks.collegeId, c.id))
    .orderBy(asc(tpoLinks.createdAt));
  return {
    links: rows.map((l) => ({
      id: l.id,
      contact_id: l.contactId,
      expires_at: iso(l.expiresAt),
      revoked: !!l.revokedAt,
      last_used_at: iso(l.lastUsedAt),
    })),
  };
}

/* ------------------------------------------------------------- public side */

/**
 * "Send me my link": the answer is always the same, so nobody can learn who is a registered placement officer. Rate limited per address and
 * per connection. The link goes by e-mail through the candidate message channel (opt-outs are read there).
 */
const pendingLinks = new Set<Promise<unknown>>();
/** For tests and a clean shutdown: wait until every queued link e-mail has been handled. */
export const flushTpoLinks = () => Promise.all([...pendingLinks]).then(() => undefined);

export async function requestTpoLink(db: Db, rawEmail: string, ip: string | null) {
  const same = {
    ok: true,
    message: "If this address belongs to a placement officer we know, a link is on its way.",
  };
  const email = normalizeEmail(String(rawEmail ?? ""));
  if (!/^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/.test(email)) return same;
  if (
    !hit(`tpo:req:ip:${ip ?? "unknown"}`, 20, 3_600_000) ||
    !hit(`tpo:req:email:${email}`, 3, 3_600_000)
  )
    throw new AtsError(
      429,
      "rate_limited",
      "Too many requests. Please wait an hour and try again.",
    );
  // The lookup, the token and the send all happen after the answer is given, so the time taken says nothing about the address.
  const work = (async () => {
    const people = await db
      .select()
      .from(collegeContacts)
      .where(
        and(
          eq(collegeContacts.emailIdx, blindIndex("email", email)),
          eq(collegeContacts.active, true),
        ),
      );
    for (const k of people) {
      const token = randomBytes(32).toString("base64url");
      await db.insert(tpoLinks).values({
        workspaceId: k.workspaceId,
        collegeId: k.collegeId,
        contactId: k.id,
        tokenHash: sha(token),
        expiresAt: new Date(Date.now() + 24 * 3_600_000),
      });
      const [c] = await db.select().from(colleges).where(eq(colleges.id, k.collegeId));
      try {
        await sendCandidateMessage({
          workspaceId: k.workspaceId,
          channel: "email",
          to: decField(k.emailEnc, aadContact(k.id, "email")) ?? email,
          subject: "Your Magnet placement portal link",
          body: `Hello ${k.name.split(" ")[0]}, open this link to see the hiring drives of ${c?.name ?? "your college"}: ${tpoLink(token)} It works for 24 hours. If you did not ask for it, ignore this message.`,
          template: "tpo_link",
        });
      } catch {
        /* the same answer either way */
      }
    }
  })().catch((e) => log.error("tpo link", { error: String(e) }));
  pendingLinks.add(work);
  void work.finally(() => pendingLinks.delete(work));
  return same;
}

export interface TpoSession {
  db: Db;
  workspaceId: string;
  collegeId: string;
  collegeName: string;
  contactId: string;
  contactName: string;
  linkId: string;
}

export async function resolveTpo(db: Db, token: string): Promise<TpoSession> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw bad();
  const [l] = await db
    .select()
    .from(tpoLinks)
    .where(eq(tpoLinks.tokenHash, sha(token)));
  if (!l || l.revokedAt || l.expiresAt < new Date()) throw bad();
  const [k] = await db.select().from(collegeContacts).where(eq(collegeContacts.id, l.contactId));
  const [c] = await db.select().from(colleges).where(eq(colleges.id, l.collegeId));
  if (!k?.active || !c) throw bad();
  if (!l.lastUsedAt || Date.now() - l.lastUsedAt.getTime() > 60_000)
    await db.update(tpoLinks).set({ lastUsedAt: new Date() }).where(eq(tpoLinks.id, l.id));
  return {
    db,
    workspaceId: l.workspaceId,
    collegeId: c.id,
    collegeName: c.name,
    contactId: k.id,
    contactName: k.name,
    linkId: l.id,
  };
}

const tpoActor = (s: TpoSession): Actor =>
  campusSystemActor(s.db, s.workspaceId, `tpo:${s.contactName} (${s.collegeName})`);

async function ownDrive(s: TpoSession, driveId: string) {
  const [d] = await s.db
    .select()
    .from(campusDrives)
    .where(
      and(
        eq(campusDrives.id, uuidOr404(driveId, "drive")),
        eq(campusDrives.collegeId, s.collegeId),
        eq(campusDrives.workspaceId, s.workspaceId),
      ),
    );
  // another college's drive looks exactly like a drive that does not exist
  if (!d || d.status === "draft") throw new AtsError(404, "not_found", "No such drive");
  return d;
}

export async function tpoOverview(s: TpoSession) {
  const rows = await s.db.execute<Record<string, any>>(sql`
    select d.id, d.name, d.status, d.mode, d.venue, d.starts_at, d.tpo_approval,
      count(st.id)::int registered,
      count(*) filter (where st.approved = false)::int pending_approval,
      count(*) filter (where st.late)::int late,
      count(*) filter (where st.status in ('invited','tested','no_show','shortlisted','waitlisted','not_selected','offered'))::int invited,
      count(*) filter (where st.result_published_at is not null and st.result_status = 'shortlisted')::int shortlisted,
      count(*) filter (where st.result_published_at is not null)::int results_published
    from campus_drives d left join campus_students st on st.drive_id = d.id
    where d.college_id = ${s.collegeId} and d.workspace_id = ${s.workspaceId} and d.status <> 'draft'
    group by d.id order by d.starts_at desc nulls last`);
  return {
    college: s.collegeName,
    contact: s.contactName,
    drives: [...rows].map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      mode: r.mode,
      venue: r.venue,
      starts_at: r.starts_at ? new Date(r.starts_at).toISOString() : null,
      needs_approval: r.tpo_approval,
      registered: r.registered,
      pending_approval: r.pending_approval,
      late: r.late,
      invited: r.invited,
      results_published: r.results_published > 0,
      shortlisted: r.results_published > 0 ? r.shortlisted : null,
    })),
  };
}

/** The students of THIS college in a drive. No e-mail or phone, no test marks and no result until a person published the results. */
export async function tpoStudents(s: TpoSession, driveId: string) {
  const d = await ownDrive(s, driveId);
  const rows = await s.db
    .select({ st: campusStudents })
    .from(campusStudents)
    .where(and(eq(campusStudents.driveId, d.id), eq(campusStudents.collegeId, s.collegeId)))
    .orderBy(asc(campusStudents.createdAt), asc(campusStudents.id))
    .limit(5000);
  return {
    drive: { id: d.id, name: d.name, status: d.status },
    students: rows.map(({ st }) => {
      const pub = !!st.resultPublishedAt;
      return {
        id: st.id,
        // only the name typed on this drive's own row; the candidate record may belong to someone else's history
        name: st.displayName ?? `Student ${refOf(st.id)}`,
        roll_no: st.rollNo,
        branch: st.branch,
        grad_year: st.gradYear,
        cgpa: st.cgpa == null ? null : Number(st.cgpa),
        approved: st.approved,
        late: st.late,
        status: statusFor(st, pub),
        result: pub ? st.resultStatus : null,
        test_percent: pub && st.testPercent != null ? Number(st.testPercent) : null,
        reference: refOf(st.id),
      };
    }),
  };
}

function statusFor(st: typeof campusStudents.$inferSelect, published: boolean) {
  if (published) return STATUS_LABEL[st.status] ?? st.status;
  if (["withdrawn", "no_show"].includes(st.status)) return STATUS_LABEL[st.status];
  if (st.late) return STATUS_LABEL.late;
  return st.approved ? "In the drive" : "Waiting for your approval";
}

const UploadInput = z.object({ rows: z.array(z.unknown()).min(1).max(1000) });
/** The college's own list. Rows are added to the drive, already approved. Repeats (in the file or already registered) are counted, never doubled. */
export async function tpoUpload(s: TpoSession, driveId: string, body: unknown) {
  const d = await ownDrive(s, driveId);
  if (["results", "closed"].includes(d.status))
    throw E.conflict("This drive no longer takes students");
  const parsed = UploadInput.safeParse(body);
  if (!parsed.success) throw E.invalid("Send a list of students (up to 1000 at a time)");
  if (!hit(`tpo:upload:${s.linkId}`, 20, 3_600_000))
    throw new AtsError(429, "rate_limited", "Too many uploads. Please wait.");
  const out = {
    added: 0,
    already_registered: 0,
    repeated_in_file: 0,
    invalid: [] as { row: number; reason: string }[],
  };
  const seen = new Set<string>();
  for (const [n, raw] of parsed.data.rows.entries()) {
    const r = StudentRow.safeParse(raw);
    if (!r.success) {
      out.invalid.push({ row: n + 1, reason: r.error.issues[0]?.message ?? "Check this row" });
      continue;
    }
    const key = r.data.email.toLowerCase();
    if (seen.has(key)) {
      out.repeated_in_file++;
      continue;
    }
    seen.add(key);
    const e = await enrolStudent(s.db, d, r.data, {
      source: "tpo_upload",
      approved: true,
      consentChannel: "tpo_list",
      label: tpoActor(s).label,
    });
    if (e.duplicate) {
      out.already_registered++;
      // the TPO's list is their go-ahead for a student who registered and waited (only a student already in THIS drive)
      if (e.student_id)
        await s.db
          .update(campusStudents)
          .set({ approved: true })
          .where(eq(campusStudents.id, e.student_id));
    } else out.added++;
  }
  const sys = tpoActor(s);
  await audit(sys, "tpo.student_list_uploaded", "campus_drive", d.id, undefined, {
    ...out,
    invalid: out.invalid.length,
  });
  await fire(sys, "tpo.student_list_uploaded", {
    drive_id: d.id,
    college_id: s.collegeId,
    added: out.added,
  });
  return out;
}

export async function tpoApprove(
  s: TpoSession,
  driveId: string,
  body: { student_ids?: string[]; all_pending?: boolean },
) {
  const d = await ownDrive(s, driveId);
  // only students of this college can be named; anything else is ignored
  body = body && typeof body === "object" ? body : {};
  let ids = Array.isArray(body?.student_ids)
    ? body.student_ids.filter((x): x is string => typeof x === "string")
    : undefined;
  if (ids?.length) {
    const mine = await s.db
      .select({ id: campusStudents.id })
      .from(campusStudents)
      .where(
        and(
          eq(campusStudents.driveId, d.id),
          eq(campusStudents.collegeId, s.collegeId),
          inArray(
            campusStudents.id,
            ids.filter((x) => /^[0-9a-f-]{36}$/.test(x)),
          ),
        ),
      );
    ids = mine.map((m) => m.id);
    if (!ids.length) return { dry_run: false, approved: 0 };
  }
  // the TPO approves their own students; a late student stays for staff to decide
  return approveIn(
    s.db,
    d,
    { student_ids: ids, all_pending: !ids?.length && !!body.all_pending },
    {},
    tpoActor(s).label,
  );
}

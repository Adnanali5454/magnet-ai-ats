/* eslint-disable @typescript-eslint/no-explicit-any */
/** College directory (plan 7.16): colleges, locations, tier, placement officers (TPOs) and their contacts, past drives and results, MoUs. */
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { parseIn } from "../offers/parse";
import {
  E,
  audit,
  fire,
  need,
  patchOf,
  isUniqueViolation,
  uuidOr404,
  type Actor,
} from "../ats/ctx";
import { blindIndex, decField, encField, normalizeEmail } from "../ats/pii";
import { collegeContacts, colleges } from "../db/schema";
import { uuidv7 } from "../db/id";
import { MOU_STATUSES, TIERS, iso, loadCollege } from "./common";

const trimOpt = (n: number) => z.string().trim().max(n).optional();
export const CollegeInput = z.object({
  name: z.string().trim().min(2).max(160),
  city: trimOpt(80),
  state: trimOpt(80),
  tier: z.enum(TIERS).default("unknown"),
  website: z.string().trim().url().max(300).optional(),
  notes: trimOpt(2000),
  mou_status: z.enum(MOU_STATUSES).default("none"),
  mou_until: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});
export type CollegeInput = z.input<typeof CollegeInput>;
export const CollegePatch = patchOf(CollegeInput);

export const ContactInput = z.object({
  name: z.string().trim().min(2).max(120),
  role: z.enum(["tpo", "coordinator"]).default("tpo"),
  email: z.string().trim().email().max(200),
  phone: z.string().trim().min(6).max(30).optional(),
});
export type ContactInput = z.input<typeof ContactInput>;

export const nameKeyOf = (name: string, city?: string | null) =>
  `${name.toLowerCase().replace(/\s+/g, " ").trim()}|${(city ?? "").toLowerCase().trim()}`;

const aadContact = (id: string, f: string) => `college_contact:${id}:${f}`;
const maskEmail = (e: string) => e.replace(/^(.{2}).*(@.*)$/, "$1***$2");

const view = (c: typeof colleges.$inferSelect) => ({
  id: c.id,
  name: c.name,
  city: c.city,
  state: c.state,
  tier: c.tier,
  website: c.website,
  notes: c.notes,
  mou_status: c.mouStatus,
  mou_until: c.mouUntil,
  created_at: iso(c.createdAt),
});

export async function createCollege(
  actor: Actor,
  raw: CollegeInput,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  const i = parseIn(CollegeInput, raw);
  if (opts.dryRun) return { dry_run: true, would: `add the college ${i.name}` };
  try {
    const [c] = await actor.db
      .insert(colleges)
      .values({
        workspaceId: actor.workspaceId,
        name: i.name,
        nameKey: nameKeyOf(i.name, i.city),
        city: i.city,
        state: i.state,
        tier: i.tier,
        website: i.website,
        notes: i.notes,
        mouStatus: i.mou_status,
        mouUntil: i.mou_until,
        createdBy: actor.userId,
      })
      .returning();
    await audit(actor, "college.created", "college", c.id, undefined, { name: c.name });
    await fire(actor, "college.created", { college_id: c.id, name: c.name, tier: c.tier });
    return view(c);
  } catch (e) {
    if (isUniqueViolation(e, "colleges_key_uq"))
      throw E.conflict("This college is already in the directory");
    throw e;
  }
}

export async function updateCollege(
  actor: Actor,
  id: string,
  raw: z.input<typeof CollegePatch>,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  const before = await loadCollege(actor, id);
  const p = parseIn(CollegePatch, raw);
  if (opts.dryRun)
    return { dry_run: true, would: `change ${Object.keys(p).join(", ") || "nothing"}` };
  const name = p.name ?? before.name;
  const city = p.city !== undefined ? p.city : before.city;
  try {
    const [c] = await actor.db
      .update(colleges)
      .set({
        ...(p.name !== undefined && { name: p.name }),
        ...(p.city !== undefined && { city: p.city }),
        ...(p.state !== undefined && { state: p.state }),
        ...(p.tier !== undefined && { tier: p.tier }),
        ...(p.website !== undefined && { website: p.website }),
        ...(p.notes !== undefined && { notes: p.notes }),
        ...(p.mou_status !== undefined && { mouStatus: p.mou_status }),
        ...(p.mou_until !== undefined && { mouUntil: p.mou_until }),
        nameKey: nameKeyOf(name, city),
      })
      .where(and(eq(colleges.id, before.id), eq(colleges.workspaceId, actor.workspaceId)))
      .returning();
    await audit(actor, "college.updated", "college", c.id, view(before), view(c));
    await fire(actor, "college.updated", { college_id: c.id });
    return view(c);
  } catch (e) {
    if (isUniqueViolation(e, "colleges_key_uq"))
      throw E.conflict("Another college has that name and city");
    throw e;
  }
}

export async function listColleges(actor: Actor, f: { q?: string; tier?: string } = {}) {
  need(actor, "campus.view");
  const rows = await actor.db.execute<Record<string, unknown>>(sql`
    select c.*,
      (select count(*)::int from campus_drives d where d.college_id = c.id) drives,
      (select count(*)::int from campus_students s where s.college_id = c.id) students,
      (select count(*)::int from campus_students s where s.college_id = c.id and s.status in ('shortlisted','offered')) selected
    from colleges c
    where c.workspace_id = ${actor.workspaceId}
      ${f.tier ? sql`and c.tier = ${f.tier}` : sql``}
      ${f.q ? sql`and c.name ilike ${"%" + f.q.replace(/[%_]/g, "") + "%"}` : sql``}
    order by c.name limit 500`);
  return {
    colleges: [...rows].map((r: any) => ({
      id: r.id,
      name: r.name,
      city: r.city,
      state: r.state,
      tier: r.tier,
      mou_status: r.mou_status,
      mou_until: r.mou_until,
      drives: r.drives,
      students: r.students,
      selected: r.selected,
    })),
  };
}

export async function addContact(
  actor: Actor,
  collegeId: string,
  raw: ContactInput,
  opts: { dryRun?: boolean } = {},
) {
  need(actor, "campus.manage");
  const c = await loadCollege(actor, collegeId);
  const i = parseIn(ContactInput, raw);
  if (opts.dryRun) return { dry_run: true, would: `add ${i.name} as ${i.role} of ${c.name}` };
  const id = uuidv7();
  const email = normalizeEmail(i.email);
  try {
    await actor.db.insert(collegeContacts).values({
      id,
      workspaceId: actor.workspaceId,
      collegeId: c.id,
      name: i.name,
      role: i.role,
      emailEnc: encField(email, aadContact(id, "email"))!,
      emailIdx: blindIndex("email", email),
      phoneEnc: encField(i.phone, aadContact(id, "phone")),
    });
  } catch (e) {
    if (isUniqueViolation(e, "college_contacts_email_uq"))
      throw E.conflict("This person is already a contact of the college");
    throw e;
  }
  await audit(actor, "college.contact_added", "college", c.id, undefined, {
    contact_id: id,
    role: i.role,
  });
  return { id, name: i.name, role: i.role, email: maskEmail(email) };
}

export async function removeContact(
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
  if (opts.dryRun) return { dry_run: true, would: `stop ${k.name} from using the portal` };
  await actor.db.update(collegeContacts).set({ active: false }).where(eq(collegeContacts.id, k.id));
  await audit(actor, "college.contact_removed", "college", k.collegeId, undefined, {
    contact_id: k.id,
  });
  return { ok: true, dry_run: false };
}

export async function getCollege(actor: Actor, id: string) {
  need(actor, "campus.view");
  const c = await loadCollege(actor, id);
  const contacts = await actor.db
    .select()
    .from(collegeContacts)
    .where(and(eq(collegeContacts.collegeId, c.id), eq(collegeContacts.active, true)))
    .orderBy(asc(collegeContacts.name));
  const reveal = actor.roles.some(
    (r) => r === "magnet_admin" || r === "recruiter" || r === "coordinator",
  );
  const past = await actor.db.execute<Record<string, unknown>>(sql`
    select d.id, d.name, d.status, d.starts_at,
      count(s.id)::int registered,
      count(*) filter (where s.status in ('tested','shortlisted','waitlisted','not_selected','offered'))::int tested,
      count(*) filter (where s.status in ('shortlisted','offered'))::int shortlisted,
      count(*) filter (where s.status = 'offered')::int offered
    from campus_drives d left join campus_students s on s.drive_id = d.id
    where d.college_id = ${c.id} group by d.id order by d.starts_at desc nulls last limit 50`);
  return {
    ...view(c),
    contacts: contacts.map((k) => {
      const email = decField(k.emailEnc, aadContact(k.id, "email")) ?? "";
      return {
        id: k.id,
        name: k.name,
        role: k.role,
        email: reveal ? email : maskEmail(email),
        phone: reveal ? decField(k.phoneEnc, aadContact(k.id, "phone")) : null,
      };
    }),
    drives: [...past].map((r: any) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      starts_at: r.starts_at ? new Date(r.starts_at).toISOString() : null,
      registered: r.registered,
      tested: r.tested,
      shortlisted: r.shortlisted,
      offered: r.offered,
    })),
  };
}

/** Review screen service: items that need a person (low confidence, missing name or contact, flagged), inline edits, approval, parsing quality. */
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  candidateFiles,
  candidateIdentities,
  candidateProfiles,
  candidates,
  injectionFlags,
  intakeBatches,
  intakeItems,
} from "../db/schema";
import { uuidv7 } from "../db/id";
import type { ParsedResume } from "../ai/prompts";
import { updateCandidate } from "../ats/candidates";
import { E, audit, has, need, uuidOr404, type Actor } from "../ats/ctx";
import { aadCandidate, aadIdentity, blindIndex, encField } from "../ats/pii";
import { searchTextOf } from "../ats/candidates";
import { itemView } from "./batches";
import { flagView } from "./flags";
import { createFromReviewedItem } from "./pipeline";
import { emptyProfile, latestRole, normaliseProfile, reviewFields, type FieldKey } from "./profile";
import { getStorage } from "./storage";
import { parseOrInvalid } from "./validate";

function guard(a: Actor) {
  if (!has(a, "magnet_admin", "recruiter", "coordinator")) throw E.forbidden();
  need(a, "candidates.write");
}
type Item = typeof intakeItems.$inferSelect;

async function loadItem(actor: Actor, id: string): Promise<Item> {
  const [i] = await actor.db
    .select()
    .from(intakeItems)
    .where(
      and(
        eq(intakeItems.id, uuidOr404(id, "item")),
        eq(intakeItems.workspaceId, actor.workspaceId),
      ),
    );
  if (!i) throw E.notFound("No such item");
  return i;
}

export async function reviewQueue(
  actor: Actor,
  opts: { batchId?: string; limit?: number; includeFlagged?: boolean } = {},
) {
  guard(actor);
  const rows = await actor.db
    .select()
    .from(intakeItems)
    .where(
      and(
        eq(intakeItems.workspaceId, actor.workspaceId),
        eq(intakeItems.status, "needs_review"),
        opts.batchId ? eq(intakeItems.batchId, opts.batchId) : sql`true`,
      ),
    )
    .orderBy(intakeItems.quality, desc(intakeItems.updatedAt))
    .limit(Math.min(opts.limit ?? 50, 200));
  return rows.map((i) => ({
    ...itemView(i),
    review_fields: i.profile ? reviewFields(i.profile as ParsedResume) : [],
  }));
}

export async function getReviewItem(actor: Actor, id: string) {
  guard(actor);
  const i = await loadItem(actor, id);
  const profile = (i.profile as ParsedResume | null) ?? emptyProfile();
  const flags = await actor.db.select().from(injectionFlags).where(eq(injectionFlags.itemId, i.id));
  let text: string | null = null;
  let fileUrl: string | null = null;
  if (i.fileId) {
    const [f] = await actor.db
      .select({ t: candidateFiles.parsedText })
      .from(candidateFiles)
      .where(eq(candidateFiles.id, i.fileId));
    text = f?.t?.slice(0, 60_000) ?? null;
  }
  if (i.storageKey)
    fileUrl = await getStorage()
      .presignGet(i.storageKey, {
        expiresInSeconds: 300,
        filename: i.filename,
        contentType: i.mime ?? undefined,
      })
      .catch(() => null);
  return {
    ...itemView(i),
    profile,
    review_fields: reviewFields(profile),
    parse_info: i.parseInfo,
    flags: flags.map(flagView),
    text,
    file_url: fileUrl,
  };
}

const Edu = z.object({
  institution: z.string().max(160),
  degree: z.string().max(100).nullable().optional(),
  field: z.string().max(100).nullable().optional(),
  year: z.number().int().nullable().optional(),
});
const Exp = z.object({
  company: z.string().max(160),
  title: z.string().max(160).nullable().optional(),
  start: z.string().max(7).nullable().optional(),
  end: z.string().max(7).nullable().optional(),
  months: z.number().int().min(0).max(900).nullable().optional(),
  current: z.boolean().optional(),
});
export const ProfileEdit = z
  .object({
    fullName: z.string().max(160).nullable(),
    email: z.string().max(200).nullable(),
    phone: z.string().max(40).nullable(),
    headline: z.string().max(200).nullable(),
    location: z.string().max(160).nullable(),
    totalExperienceMonths: z.number().int().min(0).max(900).nullable(),
    noticePeriodDays: z.number().int().min(0).max(365).nullable(),
    currentCtc: z.number().min(0).nullable(),
    expectedCtc: z.number().min(0).nullable(),
    skills: z.array(z.string().max(60)).max(60),
    languages: z.array(z.string().max(40)).max(12),
    certifications: z.array(z.string().max(160)).max(20),
    education: z.array(Edu).max(10),
    experience: z.array(Exp).max(30),
    links: z.array(z.object({ label: z.string().max(30), url: z.string().max(300) })).max(10),
  })
  .partial();
export type ProfileEdit = z.infer<typeof ProfileEdit>;

const FIELD_OF: Record<string, FieldKey> = {
  fullName: "fullName",
  email: "email",
  phone: "phone",
  location: "location",
  links: "links",
  education: "education",
  experience: "experience",
  skills: "skills",
  certifications: "certifications",
  languages: "languages",
  noticePeriodDays: "noticePeriod",
  currentCtc: "ctc",
  expectedCtc: "ctc",
  totalExperienceMonths: "totalExperience",
  headline: "fullName",
};

/** Apply a person's edits to the item's profile (and to the candidate when one exists). Edited fields get full confidence. */
export async function editItem(actor: Actor, id: string, raw: ProfileEdit, dryRun = false) {
  guard(actor);
  const edit = parseOrInvalid(ProfileEdit, raw);
  const i = await loadItem(actor, id);
  const cur = (i.profile as ParsedResume | null) ?? emptyProfile();
  const next: ParsedResume = { ...cur, fieldConfidence: { ...cur.fieldConfidence } };
  for (const [k, v] of Object.entries(edit)) {
    (next as Record<string, unknown>)[k] = v;
    const f = FIELD_OF[k];
    if (f && k !== "headline") next.fieldConfidence[f] = 1;
  }
  if (edit.email !== undefined) next.emails = edit.email ? [edit.email] : [];
  if (edit.phone !== undefined) next.phones = edit.phone ? [edit.phone] : [];
  const norm = normaliseProfile({
    ...next,
    experience: next.experience.map((e) => ({
      company: e.company,
      title: e.title ?? null,
      start: e.start ?? null,
      end: e.end ?? null,
      months: e.months ?? null,
      current: !!e.current,
    })),
    education: next.education.map((e) => ({
      institution: e.institution,
      degree: e.degree ?? null,
      field: e.field ?? null,
      year: e.year ?? null,
    })),
  });
  if (edit.email && !norm.email) throw E.invalid("That email address is not valid");
  if (edit.phone && !norm.phone) throw E.invalid("That phone number is not valid");
  if (dryRun)
    return {
      dry_run: true,
      would: "save these edits and mark the edited fields as checked",
      fields: Object.keys(edit),
    };
  await actor.db
    .update(intakeItems)
    .set({
      profile: norm,
      fieldConfidence: norm.fieldConfidence,
      quality: norm.confidence,
      updatedAt: new Date(),
    })
    .where(eq(intakeItems.id, i.id));
  let candidateId = i.candidateId;
  if (candidateId) await applyToCandidate(actor, candidateId, norm, edit);
  else if (norm.fullName && (norm.email || norm.phone))
    candidateId = await createFromReviewedItem(actor.db, i.id, actor.userId);
  await audit(actor, "intake.item_edited", "intake_item", i.id, undefined, {
    fields: Object.keys(edit),
    candidate_id: candidateId,
  });
  return { dry_run: false, item: await getReviewItem(actor, i.id) };
}

async function applyToCandidate(
  actor: Actor,
  candidateId: string,
  p: ParsedResume,
  edit: ProfileEdit,
) {
  const role = latestRole(p);
  await updateCandidate(actor, candidateId, {
    fullName: p.fullName ?? undefined,
    headline: p.headline ?? undefined,
    currentCompany: role.company ?? undefined,
    currentTitle: role.title ?? undefined,
    city: p.location?.split(",")[0]?.trim() || undefined,
    totalExperienceMonths: p.totalExperienceMonths ?? undefined,
    noticePeriodDays: p.noticePeriodDays ?? undefined,
    skills: p.skills,
  });
  // contacts: add the corrected value as a new primary identity and move the mirror columns
  for (const kind of ["email", "phone"] as const) {
    const value = kind === "email" ? p.email : p.phone;
    if (edit[kind] === undefined || !value) continue;
    const idx = blindIndex(kind, value);
    const [have] = await actor.db
      .select()
      .from(candidateIdentities)
      .where(
        and(
          eq(candidateIdentities.candidateId, candidateId),
          eq(candidateIdentities.kind, kind),
          eq(candidateIdentities.valueIdx, idx),
        ),
      );
    await actor.db
      .update(candidateIdentities)
      .set({ isPrimary: false })
      .where(
        and(eq(candidateIdentities.candidateId, candidateId), eq(candidateIdentities.kind, kind)),
      );
    if (have)
      await actor.db
        .update(candidateIdentities)
        .set({ isPrimary: true })
        .where(eq(candidateIdentities.id, have.id));
    else {
      const iid = uuidv7();
      await actor.db.insert(candidateIdentities).values({
        id: iid,
        workspaceId: actor.workspaceId,
        candidateId,
        kind,
        label: "primary",
        valueEnc: encField(value, aadIdentity(iid))!,
        valueIdx: idx,
        isPrimary: true,
      });
    }
    await actor.db
      .update(candidates)
      .set(
        kind === "email"
          ? { emailEnc: encField(value, aadCandidate(candidateId, "email")), emailIdx: idx }
          : { phoneEnc: encField(value, aadCandidate(candidateId, "phone")), phoneIdx: idx },
      )
      .where(eq(candidates.id, candidateId));
  }
  const [c] = await actor.db.select().from(candidates).where(eq(candidates.id, candidateId));
  await actor.db
    .update(candidates)
    .set({
      searchText: searchTextOf({
        fullName: c.fullName,
        headline: c.headline,
        currentCompany: c.currentCompany,
        currentTitle: c.currentTitle,
        city: c.city,
        skills: c.skills,
      }),
    })
    .where(eq(candidates.id, candidateId));
  const [last] = await actor.db
    .select({ v: candidateProfiles.version })
    .from(candidateProfiles)
    .where(eq(candidateProfiles.candidateId, candidateId))
    .orderBy(desc(candidateProfiles.version))
    .limit(1);
  await actor.db
    .update(candidateProfiles)
    .set({ isCurrent: false })
    .where(eq(candidateProfiles.candidateId, candidateId));
  await actor.db.insert(candidateProfiles).values({
    workspaceId: actor.workspaceId,
    candidateId,
    version: (last?.v ?? 0) + 1,
    origin: "manual",
    data: p,
    confidence: p.confidence,
    fieldConfidence: p.fieldConfidence,
    isCurrent: true,
    createdBy: actor.userId,
  });
}

export async function approveItem(actor: Actor, id: string, dryRun = false) {
  guard(actor);
  const i = await loadItem(actor, id);
  if (!i.candidateId)
    throw E.conflict("Fill in a name and an email or phone first, so the person can be saved");
  if (dryRun) return { dry_run: true, would: "mark this person as checked" };
  await actor.db
    .update(intakeItems)
    .set({
      status: "processed",
      reason: null,
      reviewedBy: actor.userId,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(intakeItems.id, i.id));
  await audit(
    actor,
    "intake.item_approved",
    "intake_item",
    i.id,
    { status: i.status },
    { status: "processed", candidate_id: i.candidateId },
  );
  return { dry_run: false, id: i.id, status: "processed" };
}

/** Parsing quality panel: how well intake is reading files, across a batch or the last N days. */
export async function qualityPanel(actor: Actor, opts: { batchId?: string; days?: number } = {}) {
  guard(actor);
  const since = new Date(Date.now() - (opts.days ?? 30) * 86400_000);
  const rows = await actor.db
    .select()
    .from(intakeItems)
    .where(
      and(
        eq(intakeItems.workspaceId, actor.workspaceId),
        opts.batchId ? eq(intakeItems.batchId, opts.batchId) : gte(intakeItems.createdAt, since),
      ),
    )
    .limit(5000);
  const done = rows.filter((r) => r.profile);
  const avg = (xs: number[]) =>
    xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null;
  const byStatus: Record<string, number> = {};
  const byParser: Record<string, { n: number; avg_quality: number | null }> = {};
  const fieldLow: Record<string, number> = {};
  const reasons: Record<string, number> = {};
  const extraction: Record<string, number> = {};
  let ocr = 0;
  const ms: number[] = [];
  for (const r of rows) {
    byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    const info = (r.parseInfo ?? {}) as {
      parser?: string;
      ocr?: boolean;
      parseMs?: number;
      extraction?: string;
      mockAi?: boolean;
    };
    if (info.parser) {
      byParser[info.parser] ??= { n: 0, avg_quality: null };
      byParser[info.parser].n++;
    }
    if (info.ocr) ocr++;
    if (info.parseMs) ms.push(info.parseMs);
    if (info.extraction)
      extraction[`${info.extraction}${info.mockAi ? " (mock AI)" : ""}`] =
        (extraction[`${info.extraction}${info.mockAi ? " (mock AI)" : ""}`] ?? 0) + 1;
    if (r.status === "failed" && r.reason)
      reasons[r.reason.slice(0, 90)] = (reasons[r.reason.slice(0, 90)] ?? 0) + 1;
    if (r.profile)
      for (const f of reviewFields(r.profile as ParsedResume))
        fieldLow[f.label] = (fieldLow[f.label] ?? 0) + 1;
  }
  for (const [p, v] of Object.entries(byParser))
    v.avg_quality = avg(
      rows
        .filter(
          (r) => ((r.parseInfo ?? {}) as { parser?: string }).parser === p && r.quality != null,
        )
        .map((r) => r.quality as number),
    );
  const top = (o: Record<string, number>, n = 6) =>
    Object.entries(o)
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([label, count]) => ({ label, count }));
  return {
    window_days: opts.batchId ? null : (opts.days ?? 30),
    items: rows.length,
    read_ok: done.length,
    average_quality: avg(done.map((r) => r.quality ?? 0)),
    needs_review: byStatus.needs_review ?? 0,
    failed: (byStatus.failed ?? 0) + (byStatus.blocked ?? 0),
    duplicates: byStatus.duplicate ?? 0,
    ocr_share: rows.length ? Math.round((ocr / rows.length) * 100) / 100 : 0,
    average_parse_ms: ms.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) : null,
    manipulation_flags: rows.reduce((s, r) => s + r.securityFlags, 0),
    by_status: byStatus,
    by_parser: byParser,
    extraction_method: extraction,
    fields_most_often_unsure: top(fieldLow),
    top_failure_reasons: top(reasons),
  };
}

export async function itemsForBatchIds(actor: Actor, ids: string[]) {
  return actor.db
    .select()
    .from(intakeItems)
    .where(and(eq(intakeItems.workspaceId, actor.workspaceId), inArray(intakeItems.id, ids)));
}
void intakeBatches;

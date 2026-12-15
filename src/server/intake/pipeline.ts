/**
 * The intake pipeline for one item (a file or a spreadsheet row): scan, parse, protect, extract, enrich, dedupe, create, route, notify.
 * `processItem` is idempotent: running it again on a finished item does nothing, and on a failed item starts over. The queue job
 * `intake.process_item` (queue/jobs/intake.ts) calls it; tests and the inline mode call it directly.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { uuidv7 } from "../db/id";
import {
  candidateFiles,
  candidateProfiles,
  candidates,
  injectionFlags,
  intakeBatches,
  intakeItems,
  sources,
  applicationEvents,
} from "../db/schema";
import { runTask, type AiContext } from "../ai/gateway";
import type { ParsedResume } from "../ai/prompts";
import { ruleExtract } from "../ai/rule-extract";
import { addApplication } from "../ats/applications";
import { createCandidate } from "../ats/candidates";
import { addToPool, createTask } from "../ats/crm";
import { AtsError, audit, fire, type Actor } from "../ats/ctx";
import { storedAlias } from "../screening/blind";
import { rolesOfUser } from "../services/bootstrap";
import { users } from "../db/schema";
import {
  getIntakeMlClient,
  MlNeedsEngineError,
  MlUnavailableError,
  MlUnprocessableError,
  type MlClient,
  type MlParseResult,
} from "../ml/client";
import { findMatches, nameSimilarity, openReview, type Match } from "./dedupe";
import { RESUME_KINDS, sniff } from "./filetype";
import {
  applyFormFields,
  latestRole,
  normaliseProfile,
  reviewFields,
  emptyProfile,
} from "./profile";
import { assessDocument, PATTERN_VERSION, type InjectionFinding } from "./security";
import { getStorage, type StorageAdapter } from "./storage";
import { getVirusScanner, type VirusScanner } from "./virus";

export const PARSER_VERSION = "intake.v1";
export const MIN_TEXT_CHARS = 40;

export interface PipelineDeps {
  ml?: MlClient | null;
  scanner?: VirusScanner;
  storage?: StorageAdapter;
  now?: () => Date;
}

/** The acting person for pipeline work: the uploader when known (so they own the candidate), else a system actor with Magnet Admin rights. */
export async function intakeActor(
  db: Db,
  workspaceId: string,
  userId?: string | null,
  label = "intake",
): Promise<Actor> {
  if (userId) {
    const [u] = await db.select().from(users).where(eq(users.id, userId));
    if (u) {
      const roles = await rolesOfUser(db, workspaceId, userId);
      // intake writes on behalf of the workspace; agency uploads keep the agency role so ownership rules apply
      return {
        db,
        workspaceId,
        userId,
        email: u.email,
        name: u.name,
        roles: roles.length ? roles : ["recruiter"],
        label: `${label} (${u.email})`,
      };
    }
  }
  return {
    db,
    workspaceId,
    userId: null,
    email: "intake@magnet.local",
    name: "Magnet intake",
    roles: ["magnet_admin"],
    label,
  };
}

type Item = typeof intakeItems.$inferSelect;

const answersOf = (item: Item): unknown[] => {
  const a = (item.rowData as { answers?: unknown } | null)?.answers;
  return Array.isArray(a) ? a.slice(0, 50) : [];
};
/** Cover note and form answers are untrusted text too. */
export const extraTextOf = (item: Item): { channel: string; text: string }[] => {
  const r = (item.rowData ?? {}) as { coverNote?: unknown; answers?: unknown };
  const out: { channel: string; text: string }[] = [];
  if (typeof r.coverNote === "string" && r.coverNote)
    out.push({ channel: "cover_note", text: r.coverNote });
  if (Array.isArray(r.answers))
    r.answers.slice(0, 50).forEach((x, i) => {
      const t = (x as { answer?: unknown })?.answer;
      if (typeof t === "string" && t) out.push({ channel: `answer:${i + 1}`, text: t });
    });
  return out;
};

async function setItem(db: Db, id: string, set: Partial<typeof intakeItems.$inferInsert>) {
  await db
    .update(intakeItems)
    .set({ ...set, updatedAt: new Date() })
    .where(eq(intakeItems.id, id));
}

export const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

async function sourceFor(
  db: Db,
  workspaceId: string,
  key: string | null | undefined,
): Promise<string | null> {
  const [s] = await db
    .select()
    .from(sources)
    .where(and(eq(sources.workspaceId, workspaceId), eq(sources.key, key ?? "import")));
  return s?.id ?? null;
}

/** Careers site extras stored by submitApplication (rowData.careers). */
export interface CareersExtra {
  /** set by the capture channels (mailbox, Meta, WhatsApp ...): attribution only, no knock-out check, no confirmation message */
  captured?: boolean;
  /** the sender's identity is not proven (mail without dmarc=pass): never attach to an existing person by e-mail, ask a human */
  unverifiedIdentity?: boolean;
  jobCode?: string;
  attribution?: { source?: string; campaign?: string; referrer?: string; trackedLink?: string };
  answers?: { id: string; question: string; answer: string }[];
  consents?: { purpose: string; version: string }[];
  email?: string;
  phone?: string;
  name?: string;
}
const careersOf = (item: Item): CareersExtra | null =>
  ((item.rowData as { careers?: CareersExtra } | null)?.careers as CareersExtra | undefined) ??
  null;

/** sourceId, tracked link and webhook labels for an application that came through the careers site; empty for every other path. */
async function attributionFor(db: Db, item: Item, fallbackSourceKey: string | null) {
  const c = careersOf(item);
  if (!c?.attribution)
    return fallbackSourceKey
      ? { sourceId: await sourceFor(db, item.workspaceId, fallbackSourceKey) }
      : {};
  const { resolveAttribution } = await import("../careers/post-apply");
  return resolveAttribution(
    db,
    item.workspaceId,
    c.attribution,
    fallbackSourceKey ?? "careers_site",
  );
}

export interface ItemOutcome {
  status: string;
  reason?: string | null;
  candidateId?: string | null;
}

/** Run the whole pipeline for one item. Never throws for a bad file: the item becomes failed / blocked with a plain reason. Throws only when a retry makes sense. */
export async function processItem(
  db: Db,
  itemId: string,
  deps: PipelineDeps = {},
): Promise<ItemOutcome> {
  const [item] = await db.select().from(intakeItems).where(eq(intakeItems.id, itemId));
  if (!item) throw new Error("Unknown intake item");
  if (
    ["processed", "needs_review", "duplicate", "blocked"].includes(item.status) &&
    item.candidateId
  )
    return { status: item.status, reason: item.reason, candidateId: item.candidateId };
  const [batch] = await db.select().from(intakeBatches).where(eq(intakeBatches.id, item.batchId));
  if (!batch || batch.status === "cancelled") {
    await setItem(db, itemId, {
      status: "failed",
      reason: "The batch was cancelled",
      finishedAt: new Date(),
    });
    return { status: "failed", reason: "The batch was cancelled" };
  }
  await setItem(db, itemId, {
    status: "scanning",
    startedAt: new Date(),
    attempts: item.attempts + 1,
    reason: null,
  });
  try {
    return item.kind === "row"
      ? await processRow(db, item, batch, deps)
      : await processFile(db, item, batch, deps);
  } catch (e) {
    if (e instanceof MlUnavailableError) {
      await setItem(db, itemId, {
        status: "queued",
        reason: `The parser service is not answering (${e.message}). It will be tried again.`,
      });
      throw e;
    }
    if (e instanceof AtsError) {
      await setItem(db, itemId, { status: "failed", reason: e.message, finishedAt: new Date() });
      return { status: "failed", reason: e.message };
    }
    await setItem(db, itemId, {
      status: "failed",
      reason:
        "Something went wrong while reading this file. Retry it, and if it fails again send the file to support.",
      finishedAt: new Date(),
    });
    throw e;
  }
}

async function fail(
  db: Db,
  item: Item,
  status: "failed" | "blocked",
  reason: string,
  info: Record<string, unknown> = {},
): Promise<ItemOutcome> {
  await setItem(db, item.id, {
    status,
    reason,
    finishedAt: new Date(),
    parseInfo: { ...(item.parseInfo as object), ...info },
  });
  return { status, reason };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// files

async function processFile(
  db: Db,
  item: Item,
  batch: typeof intakeBatches.$inferSelect,
  deps: PipelineDeps,
): Promise<ItemOutcome> {
  const storage = deps.storage ?? getStorage();
  if (!item.storageKey)
    return fail(db, item, "failed", "The original file was not received. Upload it again.");
  const bytes = await storage.get(item.storageKey);
  const sn = sniff(bytes);
  if (!RESUME_KINDS.includes(sn.kind))
    return fail(
      db,
      item,
      "failed",
      `This file type is not supported (it looks like ${sn.kind === "unknown" ? "an unknown binary file" : sn.kind}). Use PDF, Word, RTF, text, HTML, e-mail or a picture.`,
      { kind: sn.kind },
    );
  await setItem(db, item.id, { mime: sn.mime });

  // 1. virus scan
  const scanner = deps.scanner ?? getVirusScanner();
  const verdict = await scanner.scan(bytes, item.filename);
  if (verdict.status === "infected") {
    await storage.delete(item.storageKey).catch(() => undefined);
    return fail(
      db,
      item,
      "blocked",
      `The virus scanner blocked this file (${verdict.signature ?? "malware"}). It was deleted.`,
      { virus: verdict },
    );
  }
  if (verdict.status === "error") {
    await setItem(db, item.id, {
      status: "queued",
      reason: `Virus scan did not finish: ${verdict.detail ?? "error"}. It will be tried again.`,
    });
    throw new MlUnavailableError(`virus scan: ${verdict.detail ?? "error"}`);
  }
  const virus = { scanner: scanner.name, status: verdict.status };

  // 2. the exact same file already in Magnet?
  const hash = item.sha256 ?? sha256(bytes);
  const [same] = await db
    .select({
      id: candidateFiles.id,
      candidateId: candidateFiles.candidateId,
      name: candidates.fullName,
    })
    .from(candidateFiles)
    .innerJoin(candidates, eq(candidates.id, candidateFiles.candidateId))
    .where(
      and(
        eq(candidateFiles.workspaceId, item.workspaceId),
        eq(candidateFiles.sha256, hash),
        sql`${candidates.status} <> 'merged'`,
      ),
    )
    .limit(1);
  if (same)
    return attachToExisting(db, item, batch, deps, same.candidateId, null, [], {
      kind: "same_file",
      reason: `This exact file is already in Magnet for ${(await storedAlias(db, same.candidateId)) ?? same.name}.`,
      virus,
    });

  // 3. parse
  await setItem(db, item.id, { status: "parsing" });
  const ml = deps.ml === undefined ? await getIntakeMlClient() : deps.ml;
  if (!ml)
    return fail(
      db,
      item,
      "failed",
      "No parser is available. Start the parser service (magnet-ml) or turn the built-in reader on.",
      { virus },
    );
  let parsed: MlParseResult;
  try {
    parsed = await ml.parse({
      filename: item.filename,
      contentType: sn.mime,
      dataBase64: Buffer.from(bytes).toString("base64"),
    });
  } catch (e) {
    if (e instanceof MlNeedsEngineError)
      return fail(db, item, "failed", `${e.message}. Start the parser service and retry.`, {
        virus,
        needsEngine: true,
      });
    if (e instanceof MlUnprocessableError)
      return fail(db, item, "failed", e.message, { virus, code: e.code });
    throw e;
  }
  const text = parsed.text.trim();
  if (text.replace(/\s/g, "").length < MIN_TEXT_CHARS)
    return fail(
      db,
      item,
      "failed",
      parsed.ocr
        ? "Almost no text could be read from this picture or scan. Try a clearer copy."
        : "No readable text was found in this file.",
      { virus, parser: parsed.parser, pages: parsed.pages },
    );

  // 4. protect: hidden text and injection attempts
  let mlFlags: Awaited<ReturnType<MlClient["scan"]>>["flags"] = [];
  try {
    mlFlags = (await ml.scan({ text: text.slice(0, 200_000) })).flags;
  } catch {
    /* the built-in scan still runs */
  }
  const assessment = assessDocument({
    text,
    hidden: parsed.hidden,
    metadata: parsed.metadata,
    mlFlags,
    extra: extraTextOf(item),
  });

  // 5. extract
  await setItem(db, item.id, {
    status: "extracting",
    parseInfo: {
      virus,
      parser: parsed.parser,
      kind: parsed.kind,
      pages: parsed.pages,
      ocr: !!parsed.ocr,
      ocrConfidence: parsed.ocrConfidence ?? null,
      parseMs: parsed.ms ?? null,
      hiddenFindings: parsed.hidden?.length ?? 0,
      warnings: parsed.warnings ?? [],
      patternVersion: PATTERN_VERSION,
    },
  });
  const { profile: extracted, meta } = await extractProfile(
    db,
    item.workspaceId,
    batch.createdBy,
    assessment.modelText,
  );
  const profile = item.rowData
    ? applyFormFields(extracted, item.rowData as Record<string, unknown>)
    : extracted;
  const info = {
    virus,
    parser: parsed.parser,
    kind: parsed.kind,
    pages: parsed.pages,
    ocr: !!parsed.ocr,
    ocrConfidence: parsed.ocrConfidence ?? null,
    parseMs: parsed.ms ?? null,
    hiddenFindings: parsed.hidden?.length ?? 0,
    warnings: parsed.warnings ?? [],
    patternVersion: PATTERN_VERSION,
    ...meta,
  };
  if (parsed.ocr) {
    // OCR swaps look-alike characters (g for 9, 1 for l): an e-mail or number read from a picture is always worth a look
    profile.fieldConfidence.email = Math.min(profile.fieldConfidence.email, 0.65);
    profile.fieldConfidence.phone = Math.min(profile.fieldConfidence.phone, 0.8);
    if ((parsed.ocrConfidence ?? 1) < 0.7)
      for (const k of ["fullName", "phone", "experience"] as const)
        profile.fieldConfidence[k] = Math.min(profile.fieldConfidence[k], 0.6);
  }

  return finishWithProfile(db, item, batch, deps, {
    profile,
    text,
    assessment: assessment.findings,
    bytes,
    mime: sn.mime,
    hash,
    info,
  });
}

/** AI gateway first (mock or real model), the rule extractor if the gateway fails. Candidate text only ever enters as `modelText`. */
export async function extractProfile(
  db: Db,
  workspaceId: string,
  userId: string | null | undefined,
  modelText: string,
): Promise<{ profile: ParsedResume; meta: Record<string, unknown> }> {
  const ctx: AiContext = { db, workspaceId, userId: userId ?? undefined };
  try {
    const r = await runTask(ctx, "parse_resume", { text: modelText.slice(0, 40_000) });
    return {
      profile: normaliseProfile(r.output as ParsedResume),
      meta: {
        model: r.meta.model,
        provider: r.meta.provider,
        mockAi: r.meta.mock,
        promptVersion: r.meta.promptVersion,
        extraction: "ai",
        aiCallId: r.meta.callId,
      },
    };
  } catch (e) {
    return {
      profile: normaliseProfile(ruleExtract(modelText)),
      meta: {
        extraction: "rules",
        extractionNote: e instanceof Error ? e.message.slice(0, 160) : "AI unavailable",
      },
    };
  }
}

interface Finished {
  profile: ParsedResume;
  text: string;
  assessment: InjectionFinding[];
  bytes: Uint8Array | null;
  mime: string | null;
  hash: string | null;
  info: Record<string, unknown>;
  rowKind?: string;
}

/** Everything after extraction: enrich, dedupe, create, route, notify. Shared by files and spreadsheet rows. */
async function finishWithProfile(
  db: Db,
  item: Item,
  batch: typeof intakeBatches.$inferSelect,
  deps: PipelineDeps,
  f: Finished,
): Promise<ItemOutcome> {
  const profile = f.profile;
  const review = reviewFields(profile);
  const opts = (batch.options ?? {}) as {
    dryRun?: boolean;
    consent?: { channel?: string; textVersion?: string };
  };
  await setItem(db, item.id, {
    profile,
    fieldConfidence: profile.fieldConfidence,
    quality: profile.confidence,
    parseInfo: f.info,
    securityFlags: f.assessment.length,
  });

  const actor = await intakeActor(db, item.workspaceId, batch.createdBy);
  const hasContact = !!(profile.email || profile.phone);
  // dedupe
  const role = latestRole(profile);
  const matches = await findMatches(db, item.workspaceId, {
    emails: profile.emails,
    phones: profile.phones,
    links: profile.links.map((l) => l.url),
    fullName: profile.fullName,
    company: role.company,
  });
  // the same email, or the same phone / LinkedIn with a matching name, is the same person: attach to the existing record
  const emailMatch = matches.find(
    (m) =>
      m.matchedOn.includes("email") ||
      ((m.matchedOn.includes("phone") || m.matchedOn.includes("link")) &&
        nameSimilarity(profile.fullName ?? "", m.fullName) >= 0.9),
  );
  if (emailMatch && careersOf(item)?.unverifiedIdentity) {
    // the From address could be forged: adding a file to someone's record on that word alone would let anyone write to it
    const who = (await storedAlias(db, emailMatch.candidateId)) ?? emailMatch.fullName;
    const reason = `The sender could not be verified, and the ${emailMatch.matchedOn[0]} matches ${who}. Nothing was added to that person. A person should check it.`;
    await setItem(db, item.id, {
      status: "needs_review",
      reason,
      duplicateOfId: emailMatch.candidateId,
      finishedAt: new Date(),
    });
    if (f.bytes) await keepUnsavedFlags(db, item, f);
    return { status: "needs_review", reason: "unverified sender" };
  }
  if (emailMatch)
    return attachToExisting(db, item, batch, deps, emailMatch.candidateId, f, matches, {
      kind: emailMatch.matchedOn[0],
      reason: `Already in Magnet as ${(await storedAlias(db, emailMatch.candidateId)) ?? emailMatch.fullName} (same ${emailMatch.matchedOn[0]}). The new ${f.bytes ? "file and " : ""}application were added to that person.`,
    });
  if (opts.dryRun) {
    await setItem(db, item.id, {
      status: matches.length ? "duplicate" : "processed",
      reason: matches.length
        ? `Would be flagged as a possible duplicate of ${(await storedAlias(db, matches[0].candidateId)) ?? matches[0].fullName}`
        : "Dry run: nothing was saved",
      duplicateOfId: matches[0]?.candidateId ?? null,
      finishedAt: new Date(),
    });
    return { status: "processed", reason: "dry run" };
  }
  if (!profile.fullName || profile.fullName.length < 2 || !hasContact) {
    await setItem(db, item.id, {
      status: "needs_review",
      reason: !profile.fullName
        ? "No name could be found. Fill it in to save this person."
        : "No email or phone could be found. Fill one in to save this person.",
      finishedAt: new Date(),
    });
    if (f.bytes) await keepUnsavedFlags(db, item, f);
    return { status: "needs_review", reason: "missing identity" };
  }

  // create the candidate
  const sourceKey = batch.sourceKey ?? (batch.kind === "careers" ? "careers_site" : "import");
  const links = profile.links.map((l) => ({ label: l.label, url: l.url }));
  const created = await createCandidate(actor, {
    fullName: profile.fullName,
    email: profile.email ?? undefined,
    phone: profile.phone ?? undefined,
    links,
    headline: profile.headline?.slice(0, 200) ?? undefined,
    currentCompany: role.company?.slice(0, 160) ?? undefined,
    currentTitle: role.title?.slice(0, 160) ?? undefined,
    city: profile.location?.split(",")[0]?.trim().slice(0, 80) || undefined,
    totalExperienceMonths: profile.totalExperienceMonths ?? undefined,
    noticePeriodDays: profile.noticePeriodDays ?? undefined,
    skills: profile.skills.map((s) => s.slice(0, 60)).slice(0, 60),
    currentCtc: profile.currentCtc ?? undefined,
    expectedCtc: profile.expectedCtc ?? undefined,
    sourceKey,
    consent: {
      purpose: "processing",
      given: true,
      channel: opts.consent?.channel ?? (batch.kind === "careers" ? "careers_site" : "import"),
      textVersion: opts.consent?.textVersion ?? "staff-upload",
    },
    allowDuplicate: true,
  });
  const candidateId = created.candidate.id as string;
  const fileId = await storeResume(db, item, candidateId, f, actor.userId);
  await storeProfile(db, item.workspaceId, candidateId, fileId, profile, f.info, actor.userId);
  const flagIds = await storeFlags(db, item, candidateId, fileId, f.assessment, actor);
  // flags kept while the person could not be saved yet (no name or contact) now belong to the new candidate
  const adopted = await db
    .update(injectionFlags)
    .set({ candidateId, fileId })
    .where(and(eq(injectionFlags.itemId, item.id), sql`${injectionFlags.candidateId} is null`))
    .returning({ id: injectionFlags.id });
  flagIds.push(...adopted.map((a) => a.id));

  // route: job and pool
  let applicationId: string | null = null;
  if (batch.jobId) {
    try {
      const a = (await addApplication(actor, {
        candidateId,
        jobId: batch.jobId,
        ...(await attributionFor(db, item, sourceKey)),
        answers: answersOf(item),
      })) as { id: string };
      applicationId = a.id;
      if (careersOf(item)) {
        const { afterCareersApplication } = await import("../careers/post-apply");
        await afterCareersApplication(db, item, {
          applicationId,
          candidateId,
          existingPerson: false,
        });
      }
    } catch (e) {
      if (!(e instanceof AtsError)) throw e;
      await setItem(db, item.id, { reason: `Saved, but not added to the job: ${e.message}` });
    }
  }
  if (batch.poolId) await addToPool(actor, batch.poolId, candidateId).catch(() => undefined);

  // probable duplicates (phone, LinkedIn, fuzzy) wait for a person
  for (const m of matches) await openReview(db, item.workspaceId, candidateId, m);
  const status =
    review.some((r) => r.critical || r.confidence < 0.6) || flagIds.length
      ? "needs_review"
      : "processed";
  const reason = flagIds.length
    ? "Manipulation attempt flagged: a person should look at it."
    : matches.length
      ? `Possible duplicate of ${(await storedAlias(db, matches[0].candidateId)) ?? matches[0].fullName} (${matches[0].matchedOn.join(", ").replace("name_company", "name and company")}). Check the duplicates screen.`
      : review.length
        ? `Check: ${review
            .slice(0, 3)
            .map((r) => r.label.toLowerCase())
            .join(", ")}`
        : null;
  await setItem(db, item.id, {
    status: matches.length && status === "processed" ? "needs_review" : status,
    reason,
    candidateId,
    applicationId,
    fileId,
    duplicateOfId: matches[0]?.candidateId ?? null,
    finishedAt: new Date(),
  });

  // notify
  if (flagIds.length) {
    await fire(actor, "candidate.manipulation_flagged", {
      candidate_id: candidateId,
      flags: flagIds.length,
    });
    await createTask(actor, {
      title: `Check manipulation flag: ${(await storedAlias(db, candidateId)) ?? profile.fullName}`,
      candidateId,
      assigneeId: actor.userId ?? undefined,
    }).catch(() => undefined);
  }
  return { status, reason, candidateId };
}

/** A person already exists (same email, or the identical file): add the file and, if the batch has a job, the application. */
async function attachToExisting(
  db: Db,
  item: Item,
  batch: typeof intakeBatches.$inferSelect,
  deps: PipelineDeps,
  candidateId: string,
  f: Finished | null,
  matches: Match[],
  why: { kind: string; reason: string; virus?: unknown },
): Promise<ItemOutcome> {
  void deps;
  const actor = await intakeActor(db, item.workspaceId, batch.createdBy);
  const opts = (batch.options ?? {}) as { dryRun?: boolean };
  if (opts.dryRun) {
    await setItem(db, item.id, {
      status: "duplicate",
      reason: why.reason,
      duplicateOfId: candidateId,
      finishedAt: new Date(),
    });
    return { status: "duplicate", reason: why.reason, candidateId };
  }
  let fileId: string | null = null;
  let flagIds: string[] = [];
  if (f?.bytes) {
    fileId = await storeResume(db, item, candidateId, f, actor.userId, true);
    flagIds = await storeFlags(db, item, candidateId, fileId, f.assessment, actor);
    await storeProfile(
      db,
      item.workspaceId,
      candidateId,
      fileId,
      f.profile,
      f.info,
      actor.userId,
      false,
    );
  }
  let applicationId: string | null = null;
  let note = "";
  if (batch.jobId) {
    try {
      const a = (await addApplication(actor, {
        candidateId,
        jobId: batch.jobId,
        ...(await attributionFor(db, item, null)),
        answers: answersOf(item),
      })) as { id: string };
      applicationId = a.id;
      if (careersOf(item)) {
        const { afterCareersApplication } = await import("../careers/post-apply");
        await afterCareersApplication(db, item, {
          applicationId,
          candidateId,
          existingPerson: true,
        });
      }
    } catch (e) {
      if (e instanceof AtsError) {
        applicationId =
          (e.details as { application_id?: string } | undefined)?.application_id ?? null;
        note = ` ${e.message}.`;
      } else throw e;
    }
  }
  if (batch.poolId) await addToPool(actor, batch.poolId, candidateId).catch(() => undefined);
  await db.insert(applicationEvents).values({
    workspaceId: item.workspaceId,
    candidateId,
    type: "applied_again",
    actorId: actor.userId,
    actorLabel: actor.label,
    data: { item_id: item.id, via: why.kind, file_id: fileId },
  });
  for (const m of matches.filter((x) => x.candidateId !== candidateId))
    await openReview(db, item.workspaceId, candidateId, m);
  await setItem(db, item.id, {
    status: flagIds.length ? "needs_review" : "duplicate",
    reason: why.reason + note,
    candidateId,
    applicationId,
    fileId,
    duplicateOfId: candidateId,
    finishedAt: new Date(),
    ...(f
      ? {
          profile: f.profile,
          fieldConfidence: f.profile.fieldConfidence,
          quality: f.profile.confidence,
        }
      : {}),
  });
  if (flagIds.length)
    await fire(actor, "candidate.manipulation_flagged", {
      candidate_id: candidateId,
      flags: flagIds.length,
    });
  return { status: "duplicate", reason: why.reason, candidateId };
}

async function storeResume(
  db: Db,
  item: Item,
  candidateId: string,
  f: Finished,
  uploadedBy: string | null,
  asHistoryIfCurrent = false,
): Promise<string> {
  const storage = getStorage();
  const id = uuidv7();
  const makeCurrent = !asHistoryIfCurrent;
  if (makeCurrent)
    await db
      .update(candidateFiles)
      .set({ isCurrent: false })
      .where(and(eq(candidateFiles.candidateId, candidateId), eq(candidateFiles.kind, "resume")));
  await db.insert(candidateFiles).values({
    id,
    workspaceId: item.workspaceId,
    candidateId,
    kind: "resume",
    originalName: item.filename.slice(0, 255),
    mime: f.mime,
    sizeBytes: f.bytes?.length ?? item.sizeBytes,
    sha256: f.hash,
    storage: storage.kind,
    storageKey: item.storageKey,
    parsedText: f.text.slice(0, 400_000),
    parseStatus: "parsed",
    parserVersion: `${PARSER_VERSION}/${String(f.info.parser ?? "")}`,
    isCurrent: makeCurrent,
    uploadedBy,
  });
  return id;
}

async function storeProfile(
  db: Db,
  workspaceId: string,
  candidateId: string,
  fileId: string | null,
  profile: ParsedResume,
  info: Record<string, unknown>,
  by: string | null,
  current = true,
) {
  const [last] = await db
    .select({ v: candidateProfiles.version })
    .from(candidateProfiles)
    .where(eq(candidateProfiles.candidateId, candidateId))
    .orderBy(desc(candidateProfiles.version))
    .limit(1);
  if (current)
    await db
      .update(candidateProfiles)
      .set({ isCurrent: false })
      .where(eq(candidateProfiles.candidateId, candidateId));
  await db.insert(candidateProfiles).values({
    workspaceId,
    candidateId,
    version: (last?.v ?? 0) + 1,
    origin: info.extraction === "rules" ? "parser" : "ai",
    fileId,
    data: {
      ...profile,
      _intake: {
        model: info.model ?? null,
        promptVersion: info.promptVersion ?? null,
        parser: info.parser ?? null,
        mockAi: info.mockAi ?? null,
      },
    },
    confidence: profile.confidence,
    fieldConfidence: profile.fieldConfidence,
    isCurrent: current,
    createdBy: by,
  });
}

async function storeFlags(
  db: Db,
  item: Item,
  candidateId: string | null,
  fileId: string | null,
  findings: InjectionFinding[],
  actor: Actor,
): Promise<string[]> {
  if (!findings.length) return [];
  const rows = findings.map((f) => ({
    id: uuidv7(),
    workspaceId: item.workspaceId,
    candidateId,
    itemId: item.id,
    fileId,
    kind: f.kind,
    channel: f.channel,
    severity: f.severity,
    patternId: f.patternId ?? null,
    excerpt: f.excerpt.slice(0, 4000),
    page: f.page ?? null,
    score: f.score,
    detector: f.detector,
  }));
  await db.insert(injectionFlags).values(rows);
  await audit(
    actor,
    "candidate.manipulation_flagged",
    "candidate",
    candidateId ?? item.id,
    undefined,
    { flags: rows.length, channels: [...new Set(rows.map((r) => r.channel))] },
  );
  return rows.map((r) => r.id);
}

/** Keep the flags for an item that has no candidate yet (identity missing): they attach to the candidate once it is created. */
async function keepUnsavedFlags(db: Db, item: Item, f: Finished) {
  if (!f.assessment.length) return;
  const actor = await intakeActor(db, item.workspaceId, null);
  await storeFlags(db, item, null, null, f.assessment, actor);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// spreadsheet rows

async function processRow(
  db: Db,
  item: Item,
  batch: typeof intakeBatches.$inferSelect,
  deps: PipelineDeps,
): Promise<ItemOutcome> {
  const row = (item.rowData ?? {}) as Record<string, unknown>;
  const p = emptyProfile();
  const s = (k: string) =>
    typeof row[k] === "string"
      ? (row[k] as string).trim()
      : row[k] != null
        ? String(row[k]).trim()
        : "";
  const { toE164 } = await import("../ai/rule-extract");
  const { canonicalSkill } = await import("../../lib/skills-taxonomy");
  p.fullName = s("fullName") || null;
  const emails = [s("email"), ...s("emails").split(/[;,]/)]
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  p.emails = [...new Set(emails)];
  p.email = p.emails[0] ?? null;
  const phones = [s("phone"), ...s("phones").split(/[;,]/)]
    .map((x) => toE164(x))
    .filter((x): x is string => !!x);
  p.phones = [...new Set(phones)];
  p.phone = p.phones[0] ?? null;
  p.location = s("city") || s("location") || null;
  p.headline = s("headline") || null;
  const link = s("linkedin") || s("link");
  if (link)
    p.links = [
      {
        label: /linkedin/i.test(link) ? "linkedin" : "link",
        url: /^https?:/i.test(link) ? link : `https://${link}`,
      },
    ];
  const company = s("currentCompany");
  const title = s("currentTitle");
  if (company)
    p.experience = [
      { company, title: title || null, start: null, end: null, months: null, current: true },
    ];
  const yrs = Number(s("experienceYears"));
  p.totalExperienceMonths =
    Number.isFinite(yrs) && s("experienceYears") ? Math.round(yrs * 12) : null;
  p.skills = s("skills")
    .split(/[;,|]/)
    .map((x) => canonicalSkill(x) ?? x.trim())
    .filter(Boolean);
  const notice = Number(s("noticePeriodDays"));
  p.noticePeriodDays = Number.isFinite(notice) && s("noticePeriodDays") ? notice : null;
  const ctc = (k: string) => {
    const n = Number(s(k).replace(/,/g, ""));
    return Number.isFinite(n) && n > 0 ? (n < 1000 ? n * 100000 : n) : null;
  };
  p.currentCtc = ctc("currentCtc");
  p.expectedCtc = ctc("expectedCtc");
  const f = p.fieldConfidence;
  f.fullName = p.fullName ? 0.95 : 0;
  f.email = p.email && /^\S+@\S+\.\S+$/.test(p.email) ? 0.95 : 0;
  f.phone = p.phone ? 0.95 : s("phone") ? 0.3 : 0;
  f.location = p.location ? 0.9 : 0.5;
  f.links = 0.9;
  f.education = 0.5;
  f.experience = company ? 0.85 : 0.5;
  f.skills = p.skills.length ? 0.85 : 0.5;
  f.certifications = 0.5;
  f.languages = 0.5;
  f.noticePeriod = p.noticePeriodDays != null ? 0.9 : 0.5;
  f.ctc = p.currentCtc || p.expectedCtc ? 0.9 : 0.5;
  f.totalExperience = p.totalExperienceMonths != null ? 0.9 : 0.5;
  p.confidence =
    Math.round(
      ((f.fullName * 3 + f.email * 2 + f.phone * 2 + f.experience * 2 + f.skills) / 10) * 100,
    ) / 100;
  const norm = normaliseProfile(p);
  // free text cells are untrusted too: scan the headline and any note column
  const extra = ["headline", "notes", "summary"]
    .map((k) => ({ channel: `column:${k}`, text: s(k) }))
    .filter((x) => x.text);
  const assessment = assessDocument({
    text: [norm.fullName, norm.headline, ...norm.skills].filter(Boolean).join("\n"),
    extra: [...extra, ...extraTextOf(item)],
  });
  if (!norm.email && s("email"))
    return fail(db, item, "failed", `The email "${s("email").slice(0, 60)}" is not valid.`);
  if (!norm.fullName) return fail(db, item, "failed", "This row has no name.");
  if (!norm.email && !norm.phone)
    return fail(db, item, "failed", "This row has no valid email or phone.");
  return finishWithProfile(db, item, batch, deps, {
    profile: norm,
    text: Object.values(row).join(" "),
    assessment: assessment.findings,
    bytes: null,
    mime: null,
    hash: item.sha256,
    info: { parser: "spreadsheet", extraction: "mapping" },
    rowKind: "row",
  });
}

/** Used by the review screen for a person who could not be saved at first (name or contact was missing). */
export async function createFromReviewedItem(db: Db, itemId: string, actorUserId: string | null) {
  const [item] = await db.select().from(intakeItems).where(eq(intakeItems.id, itemId));
  if (!item || !item.profile) throw new AtsError(404, "not_found", "No such item");
  if (item.candidateId) return item.candidateId;
  const [batch] = await db.select().from(intakeBatches).where(eq(intakeBatches.id, item.batchId));
  const profile = normaliseProfile(item.profile as ParsedResume);
  if (!profile.fullName || !(profile.email || profile.phone))
    throw new AtsError(400, "invalid_request", "A name and an email or phone are needed");
  const f: Finished = {
    profile,
    text: "",
    assessment: [],
    bytes: null,
    mime: item.mime,
    hash: item.sha256,
    info: (item.parseInfo ?? {}) as Record<string, unknown>,
  };
  if (item.storageKey && item.kind === "file") {
    const bytes = await getStorage().get(item.storageKey);
    f.bytes = bytes;
    const [prev] = await db
      .select({ t: candidateFiles.parsedText })
      .from(candidateFiles)
      .where(eq(candidateFiles.sha256, item.sha256 ?? ""))
      .limit(1);
    f.text = prev?.t ?? "";
  }
  const out = await finishWithProfile(
    db,
    { ...item, createdBy: undefined } as Item,
    { ...batch, createdBy: actorUserId ?? batch.createdBy },
    {},
    f,
  );
  void out;
  const [after] = await db.select().from(intakeItems).where(eq(intakeItems.id, itemId));
  return after.candidateId;
}

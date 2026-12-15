/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Google Sheets and Excel Online sync. Two directions, one per sync:
 *   import  rows become candidates through intake (new rows since the last run; a full rescan once a day catches edits). A row is the
 *           same person when the e-mail or phone and name are the same, so re-running never doubles anyone.
 *   export  a snapshot of one job's pipeline is written to the tab (names follow blind mode; contact details are never written).
 * "Both ways" means one import tab and one export tab. Endpoint paths follow the Google Sheets v4 and Microsoft Graph workbook docs.
 * Fixtures: tests/capture/fixtures/sheets-*.json.
 */
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "../ats/ctx";
import { E, audit, need, uuidOr404 } from "../ats/ctx";
import { queryApplications } from "../ats/applications";
import { buildContext } from "../connectors/instance";
import { graphToken } from "../connectors/definitions/microsoft_365";
import { googleAccessToken } from "../connectors/definitions/google_workspace";
import type { ConnectorContext } from "../connectors/types";
import type { Db } from "../db/client";
import { captureSheetSyncs, jobStages, users } from "../db/schema";
import { autoMap, IMPORT_FIELDS, type Mapping } from "../intake/spreadsheet";
import { rolesOfUser } from "../services/bootstrap";
import { PermanentError, asString, safeCell, sha } from "./common";
import { channelGate, setConnectorBypass } from "./gate";
import { recordEvent, type EventRow } from "./ledger";
import { dispatchEvent, type HandlerResult } from "./process";
import { submitCaptured } from "./submit";
import { toE164 } from "../ai/rule-extract";

export type SheetProvider = "google_sheets" | "excel_online";

export interface SheetAdapter {
  provider: SheetProvider;
  read(ref: string, tab: string): Promise<string[][]>;
  /** replace the tab's contents starting at A1 */
  write(ref: string, tab: string, values: (string | number | null)[][]): Promise<void>;
}

let testAdapters: Partial<Record<SheetProvider, SheetAdapter>> = {};
const syncBypass = () => setConnectorBypass("sheets", Object.keys(testAdapters).length > 0);
export const setSheetAdapter = (p: SheetProvider, a: SheetAdapter | null) => {
  if (a) testAdapters[p] = a;
  else delete testAdapters[p];
  syncBypass();
};
export const resetSheetAdapters = () => {
  testAdapters = {};
  syncBypass();
};

const colLetter = (n: number) => {
  let s = "";
  for (let i = n; i > 0; i = Math.floor((i - 1) / 26))
    s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
};

export function googleSheets(ctx: ConnectorContext): SheetAdapter {
  const base = "https://sheets.googleapis.com/v4/spreadsheets";
  let token: string | undefined;
  const hdr = async () => ({
    authorization: `Bearer ${(token ??= await googleAccessToken(ctx))}`,
    "content-type": "application/json",
  });
  return {
    provider: "google_sheets",
    async read(ref, tab) {
      const res = await ctx.fetch(
        `${base}/${encodeURIComponent(ref)}/values/${encodeURIComponent(tab)}?majorDimension=ROWS`,
        { headers: await hdr() },
        { action: "sheet_read" },
      );
      if (res.status >= 400)
        throw new Error(`Google answered HTTP ${res.status} when reading the sheet`);
      return (((await res.json()) as any).values ?? []).map((r: unknown[]) =>
        r.map((c) => String(c ?? "")),
      );
    },
    async write(ref, tab, values) {
      const clear = await ctx.fetch(
        `${base}/${encodeURIComponent(ref)}/values/${encodeURIComponent(tab)}:clear`,
        { method: "POST", headers: await hdr(), body: "{}" },
        { action: "sheet_clear" },
      );
      if (clear.status >= 400)
        throw new Error(`Google answered HTTP ${clear.status} when clearing the tab`);
      const put = await ctx.fetch(
        `${base}/${encodeURIComponent(ref)}/values/${encodeURIComponent(`${tab}!A1`)}?valueInputOption=RAW`,
        {
          method: "PUT",
          headers: await hdr(),
          body: JSON.stringify({ majorDimension: "ROWS", values }),
        },
        { action: "sheet_write" },
      );
      if (put.status >= 400)
        throw new Error(`Google answered HTTP ${put.status} when writing the tab`);
    },
  };
}

export function excelOnline(ctx: ConnectorContext, driveDefault?: string): SheetAdapter {
  const base = "https://graph.microsoft.com/v1.0";
  let token: string | undefined;
  const hdr = async () => ({
    authorization: `Bearer ${(token ??= await graphToken(ctx))}`,
    "content-type": "application/json",
  });
  const item = (ref: string) => {
    const [d, i] = ref.includes("/") ? ref.split("/") : [driveDefault, ref];
    if (!d)
      throw new Error(
        "Set the drive id in the Excel Online connector, or use drive-id/item-id as the workbook",
      );
    return `${base}/drives/${encodeURIComponent(d)}/items/${encodeURIComponent(i)}/workbook/worksheets/${encodeURIComponent("TAB")}`;
  };
  return {
    provider: "excel_online",
    async read(ref, tab) {
      const url = `${item(ref).replace("TAB", encodeURIComponent(tab))}/usedRange(valuesOnly=true)?$select=values`;
      const res = await ctx.fetch(url, { headers: await hdr() }, { action: "sheet_read" });
      if (res.status >= 400)
        throw new Error(`Microsoft answered HTTP ${res.status} when reading the workbook`);
      return (((await res.json()) as any).values ?? []).map((r: unknown[]) =>
        r.map((c) => String(c ?? "")),
      );
    },
    async write(ref, tab, values) {
      const root = item(ref).replace("TAB", encodeURIComponent(tab));
      const clear = await ctx.fetch(
        `${root}/usedRange/clear`,
        { method: "POST", headers: await hdr(), body: JSON.stringify({ applyTo: "Contents" }) },
        { action: "sheet_clear" },
      );
      if (clear.status >= 400 && clear.status !== 404)
        throw new Error(`Microsoft answered HTTP ${clear.status} when clearing the worksheet`);
      const cols = Math.max(1, ...values.map((r) => r.length));
      const address = `A1:${colLetter(cols)}${Math.max(1, values.length)}`;
      const res = await ctx.fetch(
        `${root}/range(address='${address}')`,
        { method: "PATCH", headers: await hdr(), body: JSON.stringify({ values }) },
        { action: "sheet_write" },
      );
      if (res.status >= 400)
        throw new Error(`Microsoft answered HTTP ${res.status} when writing the worksheet`);
    },
  };
}

async function adapterFor(
  db: Db,
  workspaceId: string,
  provider: SheetProvider,
): Promise<SheetAdapter> {
  if (testAdapters[provider]) return testAdapters[provider]!;
  if (provider === "google_sheets") {
    const ctx = await buildContext(db, workspaceId, "google_workspace");
    if (!ctx.connectorId) throw new PermanentError("Google Workspace is not set up");
    return googleSheets(ctx);
  }
  const ms = await buildContext(db, workspaceId, "microsoft_365");
  if (!ms.connectorId) throw new PermanentError("Microsoft 365 is not set up");
  const xl = await buildContext(db, workspaceId, "excel_online");
  return excelOnline(ms, asString(xl.config.driveId));
}

// ---- syncs (CRUD) ------------------------------------------------------------------------------------------------------------------------

export const SyncInput = z.object({
  provider: z.enum(["google_sheets", "excel_online"]),
  name: z.string().trim().min(2).max(120),
  sheet_ref: z.string().trim().min(2).max(300),
  tab: z.string().trim().min(1).max(100).default("Sheet1"),
  direction: z.enum(["import", "export"]).default("import"),
  job_id: z.string().uuid().nullable().optional(),
  pool_id: z.string().uuid().nullable().optional(),
  mapping: z.record(z.string(), z.string().max(120)).optional(),
  every_minutes: z.number().int().min(5).max(1440).default(15),
  enabled: z.boolean().default(true),
});
export type SyncInput = z.infer<typeof SyncInput>;

const view = (r: typeof captureSheetSyncs.$inferSelect) => ({
  id: r.id,
  provider: r.provider,
  name: r.name,
  sheet_ref: r.sheetRef,
  tab: r.tab,
  direction: r.direction,
  job_id: r.jobId,
  pool_id: r.poolId,
  mapping: r.mapping,
  enabled: r.enabled,
  every_minutes: r.everyMinutes,
  last_sync_at: r.lastSyncAt?.toISOString() ?? null,
  last_error: r.lastError,
  last_result: r.lastResult,
});

export async function listSyncs(actor: Actor) {
  need(actor, "capture.view");
  const rows = await actor.db
    .select()
    .from(captureSheetSyncs)
    .where(eq(captureSheetSyncs.workspaceId, actor.workspaceId))
    .orderBy(desc(captureSheetSyncs.createdAt));
  return rows.map(view);
}

export async function createSync(actor: Actor, raw: unknown, dryRun = false) {
  need(actor, "capture.manage");
  const i = SyncInput.parse(raw);
  if (i.direction === "export" && !i.job_id) throw E.invalid("An export sync needs a job");
  if (dryRun)
    return {
      dry_run: true,
      would: `create a ${i.direction} sync with ${i.provider === "google_sheets" ? "Google Sheets" : "Excel Online"}`,
    };
  const [r] = await actor.db
    .insert(captureSheetSyncs)
    .values({
      workspaceId: actor.workspaceId,
      provider: i.provider,
      name: i.name,
      sheetRef: i.sheet_ref,
      tab: i.tab,
      direction: i.direction,
      jobId: i.job_id ?? null,
      poolId: i.pool_id ?? null,
      mapping: i.mapping ?? {},
      everyMinutes: i.every_minutes,
      enabled: i.enabled,
      createdBy: actor.userId,
    })
    .returning();
  await audit(actor, "capture.sheet_sync_created", "capture_sheet_sync", r.id, undefined, {
    provider: i.provider,
    direction: i.direction,
  });
  return view(r);
}

export async function updateSync(
  actor: Actor,
  id: string,
  patch: Partial<SyncInput>,
  dryRun = false,
) {
  need(actor, "capture.manage");
  uuidOr404(id, "sync");
  const p = SyncInput.partial().parse(patch);
  if (dryRun) return { dry_run: true, would: "update the sync", changes: Object.keys(p) };
  const [r] = await actor.db
    .update(captureSheetSyncs)
    .set({
      ...(p.name ? { name: p.name } : {}),
      ...(p.sheet_ref ? { sheetRef: p.sheet_ref } : {}),
      ...(p.tab ? { tab: p.tab } : {}),
      ...(p.job_id !== undefined ? { jobId: p.job_id } : {}),
      ...(p.pool_id !== undefined ? { poolId: p.pool_id } : {}),
      ...(p.mapping ? { mapping: p.mapping, cursor: {} } : {}),
      ...(p.every_minutes ? { everyMinutes: p.every_minutes } : {}),
      ...(p.enabled !== undefined ? { enabled: p.enabled } : {}),
    })
    .where(and(eq(captureSheetSyncs.id, id), eq(captureSheetSyncs.workspaceId, actor.workspaceId)))
    .returning();
  if (!r) throw E.notFound("No such sync");
  await audit(actor, "capture.sheet_sync_updated", "capture_sheet_sync", id, undefined, p);
  return view(r);
}

export async function deleteSync(actor: Actor, id: string, dryRun = false) {
  need(actor, "capture.manage");
  uuidOr404(id, "sync");
  if (dryRun) return { dry_run: true, would: "delete the sync (candidates already imported stay)" };
  const r = await actor.db
    .delete(captureSheetSyncs)
    .where(and(eq(captureSheetSyncs.id, id), eq(captureSheetSyncs.workspaceId, actor.workspaceId)))
    .returning({ id: captureSheetSyncs.id });
  if (!r.length) throw E.notFound("No such sync");
  await audit(actor, "capture.sheet_sync_deleted", "capture_sheet_sync", id);
  return { deleted: true };
}

// ---- running a sync ----------------------------------------------------------------------------------------------------------------------

const rowHash = (f: Record<string, string>) =>
  sha(
    `${(f.email ?? "").toLowerCase()}|${(f.phone ?? "").replace(/\D/g, "")}|${(f.fullName ?? "").toLowerCase()}`,
  ).slice(0, 24);

export interface SyncResult {
  direction: string;
  rows?: number;
  recorded?: number;
  duplicates?: number;
  invalid?: number;
  written?: number;
  headers?: string[];
  mapping?: Mapping;
  dry_run: boolean;
  problems?: string[];
}

export async function runSync(
  db: Db,
  workspaceId: string,
  id: string,
  opts: { dryRun?: boolean; now?: Date; actor?: Actor } = {},
): Promise<SyncResult> {
  const now = opts.now ?? new Date();
  const [s] = await db
    .select()
    .from(captureSheetSyncs)
    .where(and(eq(captureSheetSyncs.id, id), eq(captureSheetSyncs.workspaceId, workspaceId)));
  if (!s) throw E.notFound("No such sync");
  if (!(await channelGate(db, workspaceId, "sheets", [s.provider])).open)
    throw E.conflict("Sheets sync is switched off (the channel or its connector).");
  const dry = !!opts.dryRun;
  try {
    const adapter = await adapterFor(db, workspaceId, s.provider as SheetProvider);
    const result =
      s.direction === "export"
        ? await exportRun(db, s, adapter, dry, opts.actor)
        : await importRun(db, s, adapter, dry, now);
    if (!dry)
      await db
        .update(captureSheetSyncs)
        .set({
          lastSyncAt: now,
          lastError: null,
          lastResult: result as never,
          cursor: (result as any)._cursor ?? s.cursor,
        })
        .where(eq(captureSheetSyncs.id, id));
    delete (result as any)._cursor;
    return result;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (!dry)
      await db
        .update(captureSheetSyncs)
        .set({ lastError: message.slice(0, 300), lastSyncAt: now })
        .where(eq(captureSheetSyncs.id, id));
    throw e;
  }
}

async function importRun(
  db: Db,
  s: typeof captureSheetSyncs.$inferSelect,
  adapter: SheetAdapter,
  dry: boolean,
  now: Date,
): Promise<SyncResult & { _cursor?: unknown }> {
  const table = await adapter.read(s.sheetRef, s.tab);
  if (table.length < 2)
    return {
      direction: "import",
      rows: 0,
      recorded: 0,
      duplicates: 0,
      invalid: 0,
      dry_run: dry,
      headers: table[0] ?? [],
      problems: ["The tab needs a header row and at least one data row"],
    };
  const headers = table[0].map((h) => h.trim());
  const saved = (s.mapping ?? {}) as Mapping;
  const mapping: Mapping = Object.keys(saved).length ? saved : autoMap(headers);
  if (!mapping.fullName || (!mapping.email && !mapping.phone))
    return {
      direction: "import",
      rows: table.length - 1,
      recorded: 0,
      duplicates: 0,
      invalid: 0,
      dry_run: dry,
      headers,
      mapping,
      problems: ["Map a column to Name and to Email or Phone"],
    };
  const cursor = (s.cursor ?? {}) as { rows?: number; fullScanAt?: string };
  const fullScan =
    !cursor.fullScanAt || now.getTime() - new Date(cursor.fullScanAt).getTime() > 24 * 3_600_000;
  const startAt = fullScan || dry ? 0 : Math.min(cursor.rows ?? 0, table.length - 1);
  let recorded = 0,
    duplicates = 0,
    invalid = 0;
  const idx = (h?: string) => (h ? headers.indexOf(h) : -1);
  for (let n = startAt; n < table.length - 1; n++) {
    const row = table[n + 1];
    const f: Record<string, string> = {};
    for (const fld of IMPORT_FIELDS) {
      const i = idx(mapping[fld.key as keyof Mapping]);
      if (i >= 0 && row[i]?.trim()) f[fld.key] = row[i].trim().slice(0, 500);
    }
    if (
      !f.fullName ||
      (!f.email && !f.phone) ||
      (f.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email))
    ) {
      invalid++;
      continue;
    }
    if (dry) {
      recorded++;
      continue;
    }
    const rec = await recordEvent(db, {
      workspaceId: s.workspaceId,
      channel: "sheets",
      kind: "row",
      externalId: `sheet:${s.id}:${rowHash(f)}`,
      jobId: s.jobId,
      payload: {
        sync_id: s.id,
        row: f,
        row_number: n + 2,
        job_id: s.jobId,
        pool_id: s.poolId,
        provider: s.provider,
      },
    });
    if (rec.fresh) {
      recorded++;
      await dispatchEvent(db, rec.id);
    } else duplicates++;
  }
  return {
    direction: "import",
    rows: table.length - 1,
    recorded,
    duplicates,
    invalid,
    dry_run: dry,
    headers,
    mapping,
    _cursor: {
      rows: table.length - 1,
      fullScanAt: fullScan ? now.toISOString() : cursor.fullScanAt,
    },
  };
}

async function actorFor(db: Db, workspaceId: string, userId: string | null): Promise<Actor> {
  const [u] = userId ? await db.select().from(users).where(eq(users.id, userId)) : [];
  const roles = u ? await rolesOfUser(db, workspaceId, u.id) : [];
  if (!u || !roles.length)
    throw new PermanentError(
      "The person who set up this export no longer has access. Create it again.",
    );
  return {
    db,
    workspaceId,
    userId: u.id,
    email: u.email,
    name: u.name,
    roles,
    label: `sheet sync (${u.email})`,
  };
}

async function exportRun(
  db: Db,
  s: typeof captureSheetSyncs.$inferSelect,
  adapter: SheetAdapter,
  dry: boolean,
  given?: Actor,
): Promise<SyncResult> {
  if (!s.jobId) throw new PermanentError("An export sync needs a job");
  const actor = given ?? (await actorFor(db, s.workspaceId, s.createdBy));
  const stages = await db.select().from(jobStages).where(eq(jobStages.jobId, s.jobId));
  const stageName = new Map(stages.map((st) => [st.id, st.name]));
  const { data } = await queryApplications(actor, { jobId: s.jobId, status: "all", limit: 5000 });
  const header = [
    "Application ID",
    "Name",
    "Job",
    "Stage",
    "Status",
    "Match score",
    "Source",
    "Applied on",
    "City",
    "Experience (years)",
  ];
  const rows = data.map((a: any) => [
    a.id,
    a.full_name,
    a.job_title,
    stageName.get(a.stage_id) ?? "",
    a.status,
    a.match_score ?? "",
    a.source ?? "",
    a.applied_at?.slice(0, 10) ?? "",
    a.city ?? "",
    a.total_experience_months != null ? Math.round((a.total_experience_months / 12) * 10) / 10 : "",
  ]);
  // names, jobs and sources are candidate-supplied text: neutralise anything a spreadsheet would run as a formula
  if (!dry)
    await adapter.write(
      s.sheetRef,
      s.tab,
      [header, ...rows].map((r) => r.map((c) => safeCell(c))),
    );
  return {
    direction: "export",
    rows: rows.length,
    written: dry ? 0 : rows.length,
    dry_run: dry,
    headers: header,
  };
}

/** Called every few minutes by the queue: runs the syncs that are due. A failing sync never stops the others. */
export async function runDueSyncs(db: Db, now = new Date()) {
  const rows = await db.select().from(captureSheetSyncs).where(eq(captureSheetSyncs.enabled, true));
  const out = { due: 0, ran: 0, failed: 0 };
  for (const s of rows) {
    const due = !s.lastSyncAt || now.getTime() - s.lastSyncAt.getTime() >= s.everyMinutes * 60_000;
    if (!due) continue;
    if (!(await channelGate(db, s.workspaceId, "sheets", [s.provider])).open) continue; // switched off: not run, not counted as failed
    out.due++;
    try {
      await runSync(db, s.workspaceId, s.id, { now });
      out.ran++;
    } catch {
      out.failed++;
    }
  }
  return out;
}

export async function handleSheetEvent(
  _db: Db,
  e: EventRow,
  payload: Record<string, unknown>,
): Promise<HandlerResult> {
  const f = payload.row as Record<string, string>;
  const num = (v?: string) => (v && /^\d+(\.\d+)?$/.test(v) ? Number(v) : undefined);
  const phone = f.phone ? (toE164(f.phone) ?? f.phone) : undefined;
  const r = await submitCaptured({
    workspaceId: e.workspaceId,
    channel: "sheets",
    externalId: e.externalId,
    jobId: (payload.job_id as string | null) ?? null,
    poolId: payload.job_id ? null : ((payload.pool_id as string | null) ?? null),
    fields: {
      fullName: f.fullName,
      email: f.email,
      phone,
      city: f.city,
      linkedin: f.linkedin,
      currentCompany: f.currentCompany,
      currentTitle: f.currentTitle,
      experienceYears: num(f.experienceYears),
      noticePeriodDays: num(f.noticePeriodDays),
      currentCtc: num(f.currentCtc),
      expectedCtc: num(f.expectedCtc),
    },
    referrer: String(payload.provider ?? "sheet"),
    consentChannel: "sheet_import",
    consentVersion: "recruiter-added-v1",
  });
  if (!r.ok) throw new PermanentError(r.error);
  return {
    status: r.duplicate ? "duplicate" : "done",
    candidateId: r.candidateId,
    jobId: (payload.job_id as string | null) ?? null,
    result: { application_id: r.applicationId, row_number: payload.row_number, reason: r.reason },
  };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { setupTestDb } from "../helpers/setup-test-db";
import { candidates, captureEvents, captureSheetSyncs } from "../../src/server/db/schema";
import {
  createSync,
  deleteSync,
  listSyncs,
  runDueSyncs,
  runSync,
  setSheetAdapter,
  resetSheetAdapters,
  updateSync,
} from "../../src/server/capture/sheets";
import { runConnectorAction } from "../../src/server/connectors/actions";
import { enableConnector, fx, installFetch, ready, type Ready } from "./_kit";

const t = setupTestDb("capture");
let R: Ready;
beforeAll(async () => {
  R = await ready(t, { meta: false });
  await enableConnector(t, "google_workspace", {
    config: { clientId: "client-1" },
    credentials: { client_secret: "google-secret-0123456789", refresh_token: "rt-0123456789" },
  });
  await enableConnector(t, "microsoft_365", {
    config: { tenantId: "tenant-1", clientId: "client-1" },
    credentials: { client_secret: "graph-secret-0123456789" },
  });
  await enableConnector(t, "google_sheets", {});
  await enableConnector(t, "excel_online", { config: { driveId: "drive-1" } });
});
afterEach(() => {
  resetSheetAdapters();
  vi.unstubAllGlobals();
});

const googleStub = () =>
  installFetch([
    { test: /oauth2\.googleapis\.com\/token/, respond: () => ({ access_token: "g" }) },
    {
      test: /sheets\.googleapis\.com\/v4\/spreadsheets\/sheet-1\/values\/Sheet1:clear/,
      method: "POST",
      respond: () => ({}),
    },
    {
      test: /sheets\.googleapis\.com\/v4\/spreadsheets\/sheet-1\/values\/Sheet1!A1/,
      method: "PUT",
      respond: () => ({}),
    },
    {
      test: /sheets\.googleapis\.com\/v4\/spreadsheets\/sheet-1\/values\/Sheet1\?/,
      respond: () => fx("sheets-google.json"),
    },
  ]);

describe("Google Sheets import", () => {
  it("maps the header, checks rows (dry run), imports once, and a second run adds nobody", async () => {
    const log = googleStub();
    const sync = (await createSync(R.P.recruiter, {
      provider: "google_sheets",
      name: "Walk-in sheet",
      sheet_ref: "sheet-1",
      tab: "Sheet1",
      direction: "import",
      job_id: R.job.id,
    })) as any;
    const dry = await runSync(t.db, t.workspaceId, sync.id, { dryRun: true });
    expect(dry).toMatchObject({ dry_run: true, rows: 3, recorded: 2, invalid: 1 });
    expect(dry.mapping).toMatchObject({
      fullName: "Name",
      email: "Email",
      phone: "Mobile",
      city: "City",
      currentCompany: "Current Company",
      experienceYears: "Experience",
    });
    expect(
      await t.db.select().from(captureEvents).where(eq(captureEvents.channel, "sheets")),
    ).toHaveLength(0);
    const r = await runSync(t.db, t.workspaceId, sync.id);
    expect(r).toMatchObject({ rows: 3, recorded: 2, duplicates: 0, invalid: 1 });
    const evs = await t.db.select().from(captureEvents).where(eq(captureEvents.channel, "sheets"));
    expect(evs.map((e) => e.status)).toEqual(["done", "done"]);
    const [sana] = await t.db
      .select()
      .from(candidates)
      .where(eq(candidates.fullName, "Sana Kapoor"));
    expect(sana.city).toBe("Mumbai");
    // the sheet is read with the Google token, nothing else is called
    expect(
      log.calls
        .filter((c) => /sheets\.googleapis/.test(c.url))
        .every((c) => c.headers.authorization === "Bearer g"),
    ).toBe(true);
    const again = await runSync(t.db, t.workspaceId, sync.id, {
      now: new Date(Date.now() + 60_000),
    });
    expect(again.recorded).toBe(0);
    const full = await runSync(t.db, t.workspaceId, sync.id, {
      now: new Date(Date.now() + 3 * 86_400_000),
    }); // the daily full rescan
    expect(full).toMatchObject({ recorded: 0, duplicates: 2 });
    expect(
      await t.db.select().from(candidates).where(eq(candidates.fullName, "Sana Kapoor")),
    ).toHaveLength(1);
    const [row] = await t.db
      .select()
      .from(captureSheetSyncs)
      .where(eq(captureSheetSyncs.id, sync.id));
    expect(row.lastError).toBeNull();
    expect(row.lastSyncAt).toBeTruthy();
  });
  it("a sheet that cannot be read shows its error on the sync and does not stop the others", async () => {
    installFetch([
      { test: /oauth2\.googleapis\.com\/token/, respond: () => ({ access_token: "g" }) },
      { test: /sheets\.googleapis/, respond: () => new Response("{}", { status: 403 }) },
    ]);
    const [s] = await t.db.select().from(captureSheetSyncs);
    await expect(runSync(t.db, t.workspaceId, s.id)).rejects.toThrow(/HTTP 403/);
    expect((await listSyncs(R.P.recruiter))[0].last_error).toMatch(/HTTP 403/);
    const due = await runDueSyncs(t.db, new Date(Date.now() + 86_400_000));
    expect(due).toMatchObject({ due: 1, failed: 1 });
  });
  it("needs a mapped name and a contact column", async () => {
    setSheetAdapter("google_sheets", {
      provider: "google_sheets",
      read: async () => [
        ["Colour", "Shape"],
        ["red", "round"],
      ],
      write: async () => {},
    });
    const sync = (await createSync(R.P.recruiter, {
      provider: "google_sheets",
      name: "Bad",
      sheet_ref: "xx",
      direction: "import",
    })) as any;
    const r = await runSync(t.db, t.workspaceId, sync.id);
    expect(r.problems?.[0]).toMatch(/Map a column/);
  });
});

describe("Excel Online", () => {
  it("reads the worksheet through Graph and imports", async () => {
    const log = installFetch([
      { test: /login\.microsoftonline\.com/, respond: () => ({ access_token: "ms" }) },
      {
        test: /graph\.microsoft\.com\/v1\.0\/drives\/drive-1\/items\/item-9\/workbook\/worksheets\/Sheet1\/usedRange/,
        respond: () => fx("sheets-excel.json"),
      },
    ]);
    const sync = (await createSync(R.P.recruiter, {
      provider: "excel_online",
      name: "Excel",
      sheet_ref: "item-9",
      direction: "import",
      job_id: R.job.id,
    })) as any;
    const r = await runSync(t.db, t.workspaceId, sync.id);
    expect(r).toMatchObject({ recorded: 1 });
    expect(log.calls.some((c) => /usedRange\(valuesOnly=true\)/.test(c.url))).toBe(true);
    const [zoya] = await t.db.select().from(candidates).where(eq(candidates.fullName, "Zoya Ali"));
    expect(zoya.city).toBe("Hyderabad");
  });
});

describe("export", () => {
  it("writes the job's pipeline snapshot (no contact details) to the tab", async () => {
    let written: any[][] = [];
    setSheetAdapter("google_sheets", {
      provider: "google_sheets",
      read: async () => [],
      write: async (_r, _t, v) => void (written = v as never),
    });
    const sync = (await createSync(R.P.recruiter, {
      provider: "google_sheets",
      name: "Pipeline",
      sheet_ref: "sheet-out",
      direction: "export",
      job_id: R.job.id,
    })) as any;
    const r = await runSync(t.db, t.workspaceId, sync.id, { actor: R.P.recruiter });
    expect(r.direction).toBe("export");
    expect(written[0]).toEqual([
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
    ]);
    expect(written.length).toBeGreaterThan(2);
    const blob = JSON.stringify(written);
    expect(blob).not.toMatch(/@example\.test/);
    expect(blob).not.toMatch(/\+91|98765/);
    const dry = await runSync(t.db, t.workspaceId, sync.id, { dryRun: true, actor: R.P.recruiter });
    expect(dry).toMatchObject({ dry_run: true, written: 0 });
  });
  it("an export tied to no job is refused; a deleted sync is gone; roles are enforced", async () => {
    await expect(
      createSync(R.P.recruiter, {
        provider: "google_sheets",
        name: "NoJob",
        sheet_ref: "xx",
        direction: "export",
      }),
    ).rejects.toThrow(/needs a job/);
    await expect(
      createSync(R.P.viewer, { provider: "google_sheets", name: "Nope", sheet_ref: "xx" }),
    ).rejects.toThrow();
    const [s] = await listSyncs(R.P.recruiter);
    expect(await updateSync(R.P.recruiter, s.id, { tab: "Other" }, true)).toMatchObject({
      dry_run: true,
    });
    expect(((await updateSync(R.P.recruiter, s.id, { tab: "Other" })) as { tab: string }).tab).toBe(
      "Other",
    );
    expect(await deleteSync(R.P.recruiter, s.id)).toEqual({ deleted: true });
    expect((await listSyncs(R.P.recruiter)).find((x) => x.id === s.id)).toBeUndefined();
  });
});

describe("connector actions", () => {
  it("read_rows on the Sheets and Excel connectors shows header and sample", async () => {
    installFetch([
      { test: /oauth2\.googleapis\.com\/token/, respond: () => ({ access_token: "g" }) },
      {
        test: /sheets\.googleapis\.com\/v4\/spreadsheets\/abc\/values\/Sheet1/,
        respond: () => fx("sheets-google.json"),
      },
    ]);
    const r: any = await runConnectorAction(
      t.db,
      t.workspaceId,
      "google_sheets",
      "read_rows",
      { sheet_ref: "abc" },
      { dryRun: false },
    );
    expect(r).toMatchObject({
      rows: 3,
      header: ["Name", "Email", "Mobile", "City", "Current Company", "Experience"],
    });
  });
});

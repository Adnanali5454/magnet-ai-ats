/* eslint-disable no-irregular-whitespace, @typescript-eslint/no-unused-expressions */
/**
 * Spreadsheet import (CSV and XLSX): read, map columns (saved mappings), preview / dry run with row errors, then import through the same
 * intake pipeline as resumes. Re-importing the same sheet creates no duplicates: rows with an email or a matching phone and name attach to
 * the person who is already there. Reading XLSX uses fflate and a small XML reader (no spreadsheet library); formulas are never evaluated.
 */
import { and, eq } from "drizzle-orm";
import { unzipSync } from "fflate";
import { z } from "zod";
import { createHash } from "node:crypto";
import { importMappings, intakeItems } from "../db/schema";
import { E, audit, has, need, uuidOr404, type Actor } from "../ats/ctx";
import { toE164 } from "../ai/rule-extract";
import { createBatch, enqueueItem } from "./batches";
import { findMatches, nameSimilarity } from "./dedupe";
import { decodeText, sniff } from "./filetype";
import { limits } from "./limits";

export const IMPORT_FIELDS = [
  {
    key: "fullName",
    label: "Full name",
    synonyms: [
      "name",
      "full name",
      "candidate name",
      "candidate",
      "applicant",
      "applicant name",
      "fullname",
    ],
    required: true,
  },
  {
    key: "email",
    label: "Email",
    synonyms: ["email", "e-mail", "email id", "email address", "mail", "emailid"],
    required: false,
  },
  {
    key: "phone",
    label: "Phone",
    synonyms: [
      "phone",
      "mobile",
      "mobile number",
      "phone number",
      "contact",
      "contact number",
      "whatsapp",
      "mobile no",
    ],
    required: false,
  },
  {
    key: "city",
    label: "City",
    synonyms: ["city", "location", "current location", "place", "current city"],
    required: false,
  },
  {
    key: "currentCompany",
    label: "Current company",
    synonyms: [
      "company",
      "current company",
      "employer",
      "organisation",
      "organization",
      "current employer",
    ],
    required: false,
  },
  {
    key: "currentTitle",
    label: "Current title",
    synonyms: [
      "title",
      "designation",
      "current title",
      "role",
      "position",
      "job title",
      "current designation",
    ],
    required: false,
  },
  {
    key: "experienceYears",
    label: "Experience (years)",
    synonyms: [
      "experience",
      "years of experience",
      "total experience",
      "exp",
      "experience years",
      "yoe",
      "total exp",
    ],
    required: false,
  },
  {
    key: "skills",
    label: "Skills",
    synonyms: ["skills", "key skills", "skill set", "technologies", "tech stack"],
    required: false,
  },
  {
    key: "linkedin",
    label: "LinkedIn",
    synonyms: ["linkedin", "linkedin url", "linkedin profile", "profile link"],
    required: false,
  },
  {
    key: "noticePeriodDays",
    label: "Notice period (days)",
    synonyms: ["notice period", "notice", "notice days", "notice period days"],
    required: false,
  },
  {
    key: "currentCtc",
    label: "Current CTC",
    synonyms: ["current ctc", "ctc", "current salary", "present ctc"],
    required: false,
  },
  {
    key: "expectedCtc",
    label: "Expected CTC",
    synonyms: ["expected ctc", "ectc", "expected salary"],
    required: false,
  },
  {
    key: "headline",
    label: "Headline",
    synonyms: ["headline", "summary", "profile summary"],
    required: false,
  },
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number]["key"];
export type Mapping = Partial<Record<ImportField, string>>;

// ---- reading ------------------------------------------------------------------------------------------------------------------

export function parseCsv(text: string): string[][] {
  const t = text.replace(/^﻿/, "");
  const first = t.split(/\r?\n/, 1)[0] ?? "";
  const delim = [",", ";", "\t", "|"]
    .map((d) => [d, first.split(d).length] as const)
    .sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === '"' && t[i + 1] === '"') ((cell += '"'), i++);
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === delim) (row.push(cell), (cell = ""));
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && t[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows.map((r) => r.map((x) => x.trim()));
}

const ent = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) =>
    e[0] === "#"
      ? String.fromCodePoint(
          e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10),
        )
      : (({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[
          e.toLowerCase()
        ] ?? m),
  );
const colIndex = (ref: string) =>
  [...ref.replace(/\d+/g, "")].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

export function parseXlsx(bytes: Uint8Array): { sheets: string[]; rows: string[][] } {
  const L = limits();
  let total = 0;
  const files = unzipSync(bytes, {
    filter: (f) => {
      total += f.originalSize;
      if (total > 100 * 1024 * 1024) throw E.invalid("This spreadsheet is too large when unpacked");
      return (
        /^xl\/(workbook\.xml|sharedStrings\.xml|worksheets\/sheet1\.xml)$/.test(f.name) ||
        /^xl\/worksheets\/sheet\d+\.xml$/.test(f.name)
      );
    },
  });
  const u = (n: string) => (files[n] ? Buffer.from(files[n]).toString("utf8") : "");
  const sheets = [...u("xl/workbook.xml").matchAll(/<sheet\b[^>]*name="([^"]*)"/g)].map((m) =>
    ent(m[1]),
  );
  const shared = [...u("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    ent([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join("")),
  );
  const sheet = u("xl/worksheets/sheet1.xml");
  const rows: string[][] = [];
  for (const rm of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const r: string[] = [];
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = /r="([A-Z]+\d+)"/.exec(cm[1])?.[1];
      const t = /t="(\w+)"/.exec(cm[1])?.[1];
      const v = /<v>([\s\S]*?)<\/v>/.exec(cm[2] ?? "")?.[1];
      const isv = /<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>/.exec(cm[2] ?? "")?.[1];
      let val = "";
      if (t === "s" && v != null) val = shared[Number(v)] ?? "";
      else if (t === "inlineStr" && isv != null) val = ent(isv);
      else if (v != null) val = ent(v);
      const idx = ref ? colIndex(ref) : r.length;
      if (idx >= L.maxImportColumns) continue;
      while (r.length < idx) r.push("");
      r[idx] = val.trim();
    }
    if (r.some((x) => x)) rows.push(r);
    if (rows.length > L.maxImportRows + 1) break;
  }
  return { sheets, rows };
}

export function readTable(
  bytes: Uint8Array,
  filename: string,
): { headers: string[]; rows: string[][] } {
  const L = limits();
  if (bytes.length > L.maxImportBytes)
    throw E.invalid(
      `The file is larger than ${(L.maxImportBytes / 1048576).toFixed(0)} MB. Split it into smaller files.`,
    );
  const sn = sniff(bytes);
  let table: string[][];
  if (sn.kind === "xlsx") table = parseXlsx(bytes).rows;
  else if (sn.kind === "txt" || /\.(csv|tsv|txt)$/i.test(filename))
    table = parseCsv(decodeText(bytes));
  else
    throw E.invalid("Upload a CSV or XLSX file. (Old .xls files: save them as XLSX or CSV first.)");
  if (table.length < 2) throw E.invalid("The sheet needs a header row and at least one data row.");
  const headers = table[0].map((h) => h.trim());
  if (headers.length > L.maxImportColumns)
    throw E.invalid(`The sheet has more than ${L.maxImportColumns} columns.`);
  const rows = table.slice(1);
  if (rows.length > L.maxImportRows)
    throw E.invalid(
      `The sheet has ${rows.length} rows. The limit is ${L.maxImportRows} per import: split it.`,
    );
  return { headers, rows };
}

export function autoMap(headers: string[]): Mapping {
  const m: Mapping = {};
  const used = new Set<string>();
  for (const f of IMPORT_FIELDS) {
    const hit = headers.find(
      (h) =>
        !used.has(h) &&
        (f.synonyms as readonly string[]).includes(h.toLowerCase().replace(/[_]+/g, " ").trim()),
    );
    if (hit) ((m[f.key] = hit), used.add(hit));
  }
  return m;
}

const MappingSchema = z.record(z.string(), z.string().max(120));

function rowToData(headers: string[], row: string[], mapping: Mapping): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [field, header] of Object.entries(mapping)) {
    const i = headers.indexOf(header as string);
    if (i >= 0 && row[i]) out[field] = row[i];
  }
  return out;
}

export interface RowCheck {
  row: number; // 1 = first data row
  errors: string[];
  data: Record<string, string>;
}
function checkRow(n: number, data: Record<string, string>): RowCheck {
  const errors: string[] = [];
  if (!data.fullName) errors.push("No name");
  if (data.email && !/^\S+@\S+\.\S{2,}$/.test(data.email))
    errors.push(`Email "${data.email.slice(0, 40)}" is not valid`);
  if (data.phone && !toE164(data.phone))
    errors.push(`Phone "${data.phone.slice(0, 30)}" is not a valid number`);
  if (!data.email && !data.phone) errors.push("No email or phone");
  if (data.experienceYears && !Number.isFinite(Number(data.experienceYears)))
    errors.push("Experience is not a number");
  return { row: n, errors, data };
}

export interface PreviewResult {
  headers: string[];
  mapping: Mapping;
  total_rows: number;
  sample: RowCheck[];
  row_errors: RowCheck[];
  would_create: number;
  would_attach: number;
  repeated_in_file: number;
  missing_required: string[];
}

/** Dry run: reads and checks every row, counts what would be created or attached, writes nothing. */
export async function previewImport(
  actor: Actor,
  bytes: Uint8Array,
  filename: string,
  mappingIn?: Mapping,
): Promise<PreviewResult> {
  need(actor, "candidates.write");
  const { headers, rows } = readTable(bytes, filename);
  const mapping =
    mappingIn && Object.keys(mappingIn).length
      ? (MappingSchema.parse(mappingIn) as Mapping)
      : autoMap(headers);
  const missing = IMPORT_FIELDS.filter((f) => f.required && !mapping[f.key]).map((f) => f.label);
  const checks = rows.map((r, i) => checkRow(i + 1, rowToData(headers, r, mapping)));
  let create = 0;
  let attach = 0;
  let repeated = 0;
  const seen = new Set<string>();
  for (const c of checks) {
    if (c.errors.length) continue;
    const key = (c.data.email ?? "").toLowerCase() || toE164(c.data.phone ?? "") || c.data.fullName;
    if (seen.has(key)) {
      repeated++;
      continue;
    }
    seen.add(key);
    const phone = c.data.phone ? toE164(c.data.phone) : null;
    const m = await findMatches(actor.db, actor.workspaceId, {
      emails: c.data.email ? [c.data.email] : [],
      phones: phone ? [phone] : [],
      fullName: c.data.fullName,
      company: c.data.currentCompany,
    });
    const same = m.find(
      (x) =>
        x.matchedOn.includes("email") ||
        ((x.matchedOn.includes("phone") || x.matchedOn.includes("link")) &&
          nameSimilarity(c.data.fullName, x.fullName) >= 0.9),
    );
    if (same) attach++;
    else create++;
  }
  return {
    headers,
    mapping,
    total_rows: rows.length,
    sample: checks.slice(0, 20),
    row_errors: checks.filter((c) => c.errors.length).slice(0, 200),
    would_create: create,
    would_attach: attach,
    repeated_in_file: repeated,
    missing_required: missing,
  };
}

export async function runImport(
  actor: Actor,
  bytes: Uint8Array,
  filename: string,
  opts: {
    mapping?: Mapping;
    jobId?: string | null;
    poolId?: string | null;
    name?: string;
    saveMappingAs?: string;
  },
) {
  need(actor, "candidates.write");
  if (!has(actor, "magnet_admin", "recruiter", "coordinator")) throw E.forbidden();
  const { headers, rows } = readTable(bytes, filename);
  const mapping =
    opts.mapping && Object.keys(opts.mapping).length
      ? (MappingSchema.parse(opts.mapping) as Mapping)
      : autoMap(headers);
  if (!mapping.fullName) throw E.invalid("Map a column to Full name before importing.");
  if (!mapping.email && !mapping.phone)
    throw E.invalid("Map a column to Email or Phone before importing.");
  const batch = await createBatch(actor, {
    name: opts.name ?? `Import ${filename.slice(0, 60)}`,
    kind: "spreadsheet",
    jobId: opts.jobId,
    poolId: opts.poolId,
    sourceKey: "import",
  });
  const invalid: RowCheck[] = [];
  const ids: string[] = [];
  let seq = 0;
  for (let i = 0; i < rows.length; i++) {
    const data = rowToData(headers, rows[i], mapping);
    const chk = checkRow(i + 1, data);
    seq++;
    const hash = createHash("sha256")
      .update(
        JSON.stringify([data.email?.toLowerCase() ?? "", data.phone ?? "", data.fullName ?? "", i]),
      )
      .digest("hex");
    if (chk.errors.length) invalid.push(chk);
    const [it] = await actor.db
      .insert(intakeItems)
      .values({
        workspaceId: actor.workspaceId,
        batchId: batch.id,
        seq,
        kind: "row",
        filename: `row ${i + 2}`,
        sha256: hash,
        status: chk.errors.length ? "failed" : "queued",
        reason: chk.errors.length ? chk.errors.join("; ") : null,
        rowData: data,
        finishedAt: chk.errors.length ? new Date() : null,
      })
      .onConflictDoNothing()
      .returning({ id: intakeItems.id });
    if (it && !chk.errors.length) ids.push(it.id);
  }
  if (opts.saveMappingAs) await saveMapping(actor, opts.saveMappingAs, mapping);
  await audit(actor, "intake.import_started", "intake_batch", batch.id, undefined, {
    rows: rows.length,
    invalid: invalid.length,
    file: filename.slice(0, 80),
  });
  for (const id of ids) await enqueueItem(id);
  return { batch_id: batch.id, rows: rows.length, queued: ids.length, row_errors: invalid.length };
}

// ---- saved mappings -------------------------------------------------------------------------------------------------------------

export async function listMappings(actor: Actor) {
  need(actor, "candidates.write");
  const rows = await actor.db
    .select()
    .from(importMappings)
    .where(eq(importMappings.workspaceId, actor.workspaceId));
  return rows.map((r) => ({ id: r.id, name: r.name, mapping: r.mapping as Mapping }));
}
export async function saveMapping(actor: Actor, name: string, mapping: Mapping) {
  need(actor, "candidates.write");
  const m = MappingSchema.parse(mapping);
  const nm = z.string().trim().min(2).max(80).parse(name);
  const [row] = await actor.db
    .insert(importMappings)
    .values({ workspaceId: actor.workspaceId, name: nm, mapping: m, createdBy: actor.userId })
    .onConflictDoUpdate({
      target: [importMappings.workspaceId, importMappings.name],
      set: { mapping: m },
    })
    .returning();
  return { id: row.id, name: row.name, mapping: row.mapping as Mapping };
}
export async function deleteMapping(actor: Actor, id: string) {
  need(actor, "candidates.write");
  await actor.db
    .delete(importMappings)
    .where(
      and(
        eq(importMappings.id, uuidOr404(id, "mapping")),
        eq(importMappings.workspaceId, actor.workspaceId),
      ),
    );
}

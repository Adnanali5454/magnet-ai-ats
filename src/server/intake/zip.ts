/* eslint-disable no-control-regex */
/**
 * ZIP upload safety: entry count, unpacked size and compression ratio limits are checked from the central directory BEFORE anything is
 * inflated; names are reduced to a safe base name (no path traversal, no absolute paths, no control characters); nested archives, spreadsheets
 * and hidden system files are not opened. Declared sizes are re-checked against the real size after inflating.
 */
import { unzipSync } from "fflate";
import { limits } from "./limits";

export interface ZipEntryResult {
  name: string; // safe base name
  path: string; // the original path, for the message
  bytes?: Uint8Array;
  skipped?: string; // plain reason
}
export class ZipRejected extends Error {}

export function safeBaseName(path: string): string | null {
  if (path.includes("\0")) return null;
  const p = path.replace(/\\/g, "/");
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.split("/").some((s) => s === ".."))
    return null;
  const base = p.split("/").filter(Boolean).pop() ?? "";
  const clean = base
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_")
    .trim()
    .slice(0, 200);
  return clean && clean !== "." ? clean : null;
}

export function expandZip(zip: Uint8Array): ZipEntryResult[] {
  const L = limits();
  const meta: { name: string; size: number; csize: number }[] = [];
  unzipSync(zip, {
    filter: (f) => {
      meta.push({ name: f.name, size: f.originalSize, csize: f.size });
      return false;
    },
  });
  const files = meta.filter((m) => !m.name.endsWith("/"));
  if (files.length > L.maxZipEntries)
    throw new ZipRejected(
      `This ZIP has ${files.length} files. The limit is ${L.maxZipEntries} per ZIP: split it into smaller ZIP files.`,
    );
  const total = files.reduce((s, m) => s + m.size, 0);
  if (total > L.maxZipUnpackedBytes)
    throw new ZipRejected(
      `This ZIP would unpack to ${(total / 1048576).toFixed(0)} MB. The limit is ${(L.maxZipUnpackedBytes / 1048576).toFixed(0)} MB.`,
    );
  const bomb = files.find(
    (m) => m.size > 1_048_576 && m.csize > 0 && m.size / m.csize > L.maxZipRatio,
  );
  if (bomb)
    throw new ZipRejected(
      `"${bomb.name.slice(0, 80)}" is compressed more than ${L.maxZipRatio} to 1, which looks like a ZIP bomb. The ZIP was not opened.`,
    );

  const results: ZipEntryResult[] = [];
  const accept = new Set<string>();
  for (const m of files) {
    const base = safeBaseName(m.name);
    if (!base) {
      results.push({
        name: "unsafe-path",
        path: m.name.slice(0, 120),
        skipped: "The file path is not safe (it points outside the ZIP). Skipped.",
      });
      continue;
    }
    if (
      /^(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(base) ||
      m.name.startsWith("__MACOSX/") ||
      base.startsWith("._")
    )
      continue;
    if (/\.(zip|rar|7z|tar|gz)$/i.test(base)) {
      results.push({
        name: base,
        path: m.name,
        skipped: "Nested archives are not opened. Unzip it and upload the files.",
      });
      continue;
    }
    if (/\.(xlsx|xls|csv)$/i.test(base)) {
      results.push({
        name: base,
        path: m.name,
        skipped: "Spreadsheets are imported on the Import tab, not with resumes.",
      });
      continue;
    }
    if (m.size > L.maxFileBytes) {
      results.push({
        name: base,
        path: m.name,
        skipped: `The file is larger than ${(L.maxFileBytes / 1048576).toFixed(0)} MB.`,
      });
      continue;
    }
    if (m.size === 0) {
      results.push({ name: base, path: m.name, skipped: "The file is empty." });
      continue;
    }
    accept.add(m.name);
  }
  if (accept.size) {
    const data = unzipSync(zip, { filter: (f) => accept.has(f.name) });
    for (const m of files) {
      if (!accept.has(m.name)) continue;
      const bytes = data[m.name];
      const base = safeBaseName(m.name)!;
      if (!bytes || bytes.length > m.size || bytes.length > L.maxFileBytes)
        results.push({
          name: base,
          path: m.name,
          skipped: "The file did not match its declared size. Skipped.",
        });
      else results.push({ name: base, path: m.name, bytes });
    }
  }
  return results;
}

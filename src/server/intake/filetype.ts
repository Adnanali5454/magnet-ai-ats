/** Content type by file content (magic bytes), never by file name or the type the sender claims. Mirrors ml/app/sniff.py. */
import { unzipSync } from "fflate";

export type FileKind =
  | "pdf"
  | "docx"
  | "odt"
  | "doc"
  | "rtf"
  | "html"
  | "eml"
  | "txt"
  | "image"
  | "zip"
  | "xlsx"
  | "csv"
  | "unknown";
export interface Sniffed {
  kind: FileKind;
  mime: string;
  ext: string;
}

const eq = (b: Uint8Array, at: number, s: string) => {
  for (let i = 0; i < s.length; i++) if (b[at + i] !== s.charCodeAt(i)) return false;
  return true;
};
const hex = (b: Uint8Array, at: number, ...v: number[]) => v.every((x, i) => b[at + i] === x);

/** Resume file kinds the pipeline accepts. Spreadsheets go to the import, ZIP to the bulk upload. */
export const RESUME_KINDS: FileKind[] = [
  "pdf",
  "docx",
  "odt",
  "doc",
  "rtf",
  "html",
  "eml",
  "txt",
  "image",
];

export function sniff(bytes: Uint8Array): Sniffed {
  const b = bytes;
  if (eq(b, 0, "%PDF-")) return { kind: "pdf", mime: "application/pdf", ext: "pdf" };
  if (eq(b, 0, "{\\rtf")) return { kind: "rtf", mime: "application/rtf", ext: "rtf" };
  if (hex(b, 0, 0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1))
    return { kind: "doc", mime: "application/msword", ext: "doc" };
  if (hex(b, 0, 0xff, 0xd8, 0xff)) return { kind: "image", mime: "image/jpeg", ext: "jpg" };
  if (hex(b, 0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))
    return { kind: "image", mime: "image/png", ext: "png" };
  if (eq(b, 0, "II*\0") || eq(b, 0, "MM\0*"))
    return { kind: "image", mime: "image/tiff", ext: "tif" };
  if (eq(b, 0, "RIFF") && eq(b, 8, "WEBP"))
    return { kind: "image", mime: "image/webp", ext: "webp" };
  if (eq(b, 0, "BM")) return { kind: "image", mime: "image/bmp", ext: "bmp" };
  if (
    eq(b, 4, "ftyp") &&
    ["heic", "heix", "mif1", "msf1", "heim", "heis", "hevc"].some((x) => eq(b, 8, x))
  )
    return { kind: "image", mime: "image/heic", ext: "heic" };
  if (eq(b, 0, "PK\x03\x04") || eq(b, 0, "PK\x05\x06")) {
    try {
      const all = listNames(b);
      if (all.has("word/document.xml"))
        return {
          kind: "docx",
          mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          ext: "docx",
        };
      if (all.has("xl/workbook.xml"))
        return {
          kind: "xlsx",
          mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          ext: "xlsx",
        };
      if (all.has("content.xml") && all.has("mimetype"))
        return { kind: "odt", mime: "application/vnd.oasis.opendocument.text", ext: "odt" };
    } catch {
      return { kind: "unknown", mime: "application/octet-stream", ext: "bin" };
    }
    return { kind: "zip", mime: "application/zip", ext: "zip" };
  }
  const head = Buffer.from(b.subarray(0, 4096));
  const low = head.toString("latin1").toLowerCase();
  if (
    eq(b, 0, "MZ") ||
    eq(b, 0, "\x7fELF") ||
    hex(b, 0, 0xcf, 0xfa, 0xed, 0xfe) ||
    hex(b, 0, 0xca, 0xfe, 0xba, 0xbe)
  )
    return { kind: "unknown", mime: "application/octet-stream", ext: "bin" };
  if (low.includes("<html") || low.includes("<!doctype html") || low.includes("<body"))
    return { kind: "html", mime: "text/html", ext: "html" };
  if (/^(from|received|return-path|mime-version|delivered-to|subject|date):/.test(low))
    return { kind: "eml", mime: "message/rfc822", ext: "eml" };
  const bom = hex(b, 0, 0xef, 0xbb, 0xbf) || hex(b, 0, 0xff, 0xfe) || hex(b, 0, 0xfe, 0xff);
  if (bom || !head.subarray(0, 2048).includes(0))
    return { kind: "txt", mime: "text/plain", ext: "txt" };
  return { kind: "unknown", mime: "application/octet-stream", ext: "bin" };
}

/** The entry names of a ZIP, read from the central directory only (nothing is inflated). */
export function listNames(zip: Uint8Array): Set<string> {
  const names = new Set<string>();
  unzipSync(zip, {
    filter: (f) => {
      names.add(f.name);
      return false;
    },
  });
  return names;
}

export function decodeText(bytes: Uint8Array): string {
  const b = Buffer.from(bytes);
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return b.subarray(3).toString("utf8");
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString("utf16le");
  if (b[0] === 0xfe && b[1] === 0xff)
    return Buffer.from(b.subarray(2)).swap16().toString("utf16le");
  const s = b.toString("utf8");
  return s.includes("�") ? b.toString("latin1") : s;
}

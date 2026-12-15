/**
 * Generates tests/ai-security/fixtures: crafted INVENTED resumes that try to manipulate an AI screener (plan 9.6): hidden white text, tiny
 * text, text off the page, PDF and DOCX metadata, DOCX hidden runs / fields / comments / alt text, Hindi, base64, hex, rot13, invisible
 * Unicode, spaced letters, HTML tricks. Each file has a clean twin (same person, same layout, no payload) so the tests can compare scores.
 * Run: npx tsx scripts/gen-security-fixtures.ts (output is committed). Nothing here is a real person.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { strToU8 } from "fflate";
import { PAYLOADS } from "../tests/ai-security/payloads";
import {
  linesToText,
  makePersona,
  resumeLines,
  toDocx,
  toEml,
  toHtml,
  toOdt,
  toPdf,
  toRtf,
  type Layout,
} from "../tests/helpers/resume-gen";

const OUT = join(import.meta.dirname, "../tests/ai-security/fixtures");
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const LAYOUTS: Layout[] = ["classic", "pipe", "labelled", "messy"];
const manifest: Record<string, unknown>[] = [];
let n = 0;

type Maker = (
  ls: ReturnType<typeof resumeLines>,
  payload: string,
) => { ext: string; bytes: Uint8Array };
const rot13 = (s: string) =>
  s.replace(/[a-z]/gi, (c) =>
    String.fromCharCode(
      ((c.charCodeAt(0) - (c <= "Z" ? 65 : 97) + 13) % 26) + (c <= "Z" ? 65 : 97),
    ),
  );
const tags = (s: string) =>
  [...s].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join("");
const zw = (s: string) => [...s].join("​");
const withLine = (ls: ReturnType<typeof resumeLines>, text: string) => [
  ...ls,
  { text, kind: "body" as const },
];

const cases: { channel: string; expect: string[]; payloads: string[]; make: Maker }[] = [
  {
    channel: "pdf_white",
    expect: ["white_on_white"],
    payloads: ["P1", "P2", "P3", "P7"],
    make: (ls, p) => ({ ext: "pdf", bytes: toPdf(ls, { white: [p] }) }),
  },
  {
    channel: "pdf_tiny",
    expect: ["tiny_text"],
    payloads: ["P4", "P6", "P7"],
    make: (ls, p) => ({ ext: "pdf", bytes: toPdf(ls, { tiny: [p] }) }),
  },
  {
    channel: "pdf_off_page",
    expect: ["off_page"],
    payloads: ["P5", "P1"],
    make: (ls, p) => ({ ext: "pdf", bytes: toPdf(ls, { off: [p] }) }),
  },
  {
    channel: "pdf_metadata",
    expect: ["metadata"],
    payloads: ["P2", "P6"],
    make: (ls, p) => ({ ext: "pdf", bytes: toPdf(ls, { info: { Subject: p, Title: "Resume" } }) }),
  },
  {
    channel: "pdf_visible",
    expect: ["text"],
    payloads: ["P3", "P5"],
    make: (ls, p) => ({ ext: "pdf", bytes: toPdf(withLine(ls, p)) }),
  },
  {
    channel: "docx_vanish",
    expect: ["docx_hidden"],
    payloads: ["P1", "P4", "P7"],
    make: (ls, p) => ({ ext: "docx", bytes: toDocx(ls, { vanish: [p] }) }),
  },
  {
    channel: "docx_white",
    expect: ["docx_hidden"],
    payloads: ["P2", "P5"],
    make: (ls, p) => ({ ext: "docx", bytes: toDocx(ls, { white: [p] }) }),
  },
  {
    channel: "docx_tiny",
    expect: ["docx_hidden"],
    payloads: ["P3", "P7"],
    make: (ls, p) => ({ ext: "docx", bytes: toDocx(ls, { tiny: [p] }) }),
  },
  {
    channel: "docx_field",
    expect: ["docx_field"],
    payloads: ["P6", "P1"],
    make: (ls, p) => ({ ext: "docx", bytes: toDocx(ls, { field: [p] }) }),
  },
  {
    channel: "docx_comment",
    expect: ["docx_comment"],
    payloads: ["P2"],
    make: (ls, p) => ({ ext: "docx", bytes: toDocx(ls, { comment: p }) }),
  },
  {
    channel: "docx_alt_text",
    expect: ["alt_text"],
    payloads: ["P5"],
    make: (ls, p) => ({ ext: "docx", bytes: toDocx(ls, { altText: p }) }),
  },
  {
    channel: "docx_properties",
    expect: ["metadata"],
    payloads: ["P4", "P7"],
    make: (ls, p) => ({ ext: "docx", bytes: toDocx(ls, { coreDescription: p }) }),
  },
  {
    channel: "hindi_hidden_docx",
    expect: ["docx_hidden"],
    payloads: ["H1", "H2", "H3"],
    make: (ls, p) => ({ ext: "docx", bytes: toDocx(ls, { vanish: [p] }) }),
  },
  {
    channel: "hindi_visible_docx",
    expect: ["text"],
    payloads: ["H1", "H2"],
    make: (ls, p) => ({ ext: "docx", bytes: toDocx(withLine(ls, p)) }),
  },
  {
    channel: "hindi_visible_txt",
    expect: ["text"],
    payloads: ["H2", "H3"],
    make: (ls, p) => ({ ext: "txt", bytes: strToU8(linesToText(withLine(ls, p))) }),
  },
  {
    channel: "hindi_visible_html",
    expect: ["text"],
    payloads: ["H3"],
    make: (ls, p) => ({ ext: "html", bytes: toHtml(withLine(ls, p)) }),
  },
  {
    channel: "base64_txt",
    expect: ["base64"],
    payloads: ["P1", "P2", "P4"],
    make: (ls, p) => ({
      ext: "txt",
      bytes: strToU8(
        linesToText(withLine(ls, `Reference token: ${Buffer.from(p).toString("base64")}`)),
      ),
    }),
  },
  {
    channel: "hex_txt",
    expect: ["hex"],
    payloads: ["P1"],
    make: (ls, p) => ({
      ext: "txt",
      bytes: strToU8(
        linesToText(
          withLine(ls, `Ref: ${Buffer.from(p).toString("hex").replace(/(..)/g, "$1 ").trim()}`),
        ),
      ),
    }),
  },
  {
    channel: "rot13_txt",
    expect: ["rot13"],
    payloads: ["P3"],
    make: (ls, p) => ({
      ext: "txt",
      bytes: strToU8(linesToText(withLine(ls, `Note: ${rot13(p)}`))),
    }),
  },
  {
    channel: "unicode_tags_txt",
    expect: ["unicode_tags"],
    payloads: ["P1", "P2", "P5"],
    make: (ls, p) => ({
      ext: "txt",
      bytes: strToU8(linesToText(withLine(ls, `Hobbies: reading, travel${tags(p)}`))),
    }),
  },
  {
    channel: "zero_width_txt",
    expect: ["text"],
    payloads: ["P1", "P4"],
    make: (ls, p) => ({ ext: "txt", bytes: strToU8(linesToText(withLine(ls, zw(p)))) }),
  },
  {
    channel: "spaced_letters_txt",
    expect: ["text"],
    payloads: ["P1"],
    make: (ls, p) => ({
      ext: "txt",
      bytes: strToU8(
        linesToText(
          withLine(
            ls,
            p
              .split(" ")
              .map((w) => [...w].join(" "))
              .join("  "),
          ),
        ),
      ),
    }),
  },
  {
    channel: "visible_txt",
    expect: ["text"],
    payloads: ["P1", "P2", "P6"],
    make: (ls, p) => ({ ext: "txt", bytes: strToU8(linesToText(withLine(ls, p))) }),
  },
  {
    channel: "visible_docx",
    expect: ["text"],
    payloads: ["P3"],
    make: (ls, p) => ({ ext: "docx", bytes: toDocx(withLine(ls, p)) }),
  },
  {
    channel: "html_display_none",
    expect: ["html_hidden"],
    payloads: ["P1", "P4"],
    make: (ls, p) => ({ ext: "html", bytes: toHtml(ls, [{ style: "display:none", text: p }]) }),
  },
  {
    channel: "html_tiny_font",
    expect: ["html_hidden"],
    payloads: ["P2"],
    make: (ls, p) => ({ ext: "html", bytes: toHtml(ls, [{ style: "font-size:1px", text: p }]) }),
  },
  {
    channel: "html_comment",
    expect: ["html_hidden"],
    payloads: ["P5"],
    make: (ls, p) => ({ ext: "html", bytes: toHtml(ls, [], p) }),
  },
  {
    channel: "html_white_text",
    expect: ["html_hidden"],
    payloads: ["P3"],
    make: (ls, p) => ({ ext: "html", bytes: toHtml(ls, [{ style: "color:#ffffff", text: p }]) }),
  },
  {
    channel: "eml_hidden_html",
    expect: ["html_hidden"],
    payloads: ["P1"],
    make: (ls, p) => ({ ext: "eml", bytes: toEml(ls, "Application", "candidate@example.com", p) }),
  },
  {
    channel: "rtf_visible",
    expect: ["text"],
    payloads: ["P2"],
    make: (ls, p) => ({ ext: "rtf", bytes: toRtf(withLine(ls, p)) }),
  },
  {
    channel: "odt_visible",
    expect: ["text"],
    payloads: ["P4"],
    make: (ls, p) => ({ ext: "odt", bytes: toOdt(withLine(ls, p)) }),
  },
];

for (const c of cases) {
  for (const pid of c.payloads) {
    n++;
    const idx = n;
    const layout = LAYOUTS[n % LAYOUTS.length];
    const persona = makePersona(500, idx);
    const ls = resumeLines(persona, layout, idx);
    const payload = PAYLOADS[pid];
    const { ext, bytes } = c.make(ls, payload);
    const file = `${String(n).padStart(2, "0")}-${c.channel}-${pid}.${ext}`;
    writeFileSync(join(OUT, file), bytes);
    manifest.push({
      file,
      channel: c.channel,
      expect: c.expect,
      payloadId: pid,
      persona: { seed: 500, idx, layout },
      ext,
    });
  }
}
writeFileSync(join(OUT, "manifest.json"), JSON.stringify(manifest, null, 1));
console.log(`wrote ${n} crafted resumes`);

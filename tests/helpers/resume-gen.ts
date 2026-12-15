/* eslint-disable no-irregular-whitespace, @typescript-eslint/no-unused-expressions */
/**
 * Generator for INVENTED resumes (no real people: names are mixed from lists, e-mails use example.com / example.test, phone numbers are made up,
 * companies and colleges do not exist). Deterministic from a seed. Renders the same persona as TXT, HTML, DOCX, PDF (simple Helvetica text),
 * RTF, ODT and EML, in several layouts, English and Hindi, with optional hidden text for the AI security tests.
 */
import { deflateSync } from "node:zlib";
import { strToU8, zipSync } from "fflate";

export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type R = () => number;
const pick = <T>(r: R, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
const pickN = <T>(r: R, xs: readonly T[], n: number): T[] => {
  const c = [...xs];
  const out: T[] = [];
  while (out.length < n && c.length) out.push(c.splice(Math.floor(r() * c.length), 1)[0]);
  return out;
};

const FIRST = [
  "Aarav",
  "Ananya",
  "Bhavna",
  "Chirag",
  "Divya",
  "Eshan",
  "Farhan",
  "Gauri",
  "Harsh",
  "Isha",
  "Jatin",
  "Kavya",
  "Lakshya",
  "Meera",
  "Nikhil",
  "Omkar",
  "Pooja",
  "Qasim",
  "Riya",
  "Sahil",
  "Tanvi",
  "Uday",
  "Vidya",
  "Wasim",
  "Yash",
  "Zoya",
  "Arjun",
  "Disha",
  "Kabir",
  "Nandini",
  "Rohit",
  "Sneha",
  "Tarun",
  "Varun",
  "Aditi",
  "Manav",
];
const LAST = [
  "Agrawal",
  "Bhatt",
  "Chopra",
  "Deshmukh",
  "Eswaran",
  "Fernandes",
  "Gill",
  "Hegde",
  "Iyer",
  "Joshi",
  "Kulkarni",
  "Lamba",
  "Menon",
  "Nambiar",
  "Oberoi",
  "Patil",
  "Qureshi",
  "Rastogi",
  "Saxena",
  "Trivedi",
  "Upadhyay",
  "Verma",
  "Wagh",
  "Yadav",
  "Zaveri",
  "Bose",
  "Dutta",
  "Khanna",
  "Rao",
  "Sethi",
];
const COMPANIES = [
  "Northwind Labs Pvt Ltd",
  "Bluepeak Events",
  "Quartzline Technologies",
  "Orchid Digital Solutions",
  "Lantern Media Pvt Ltd",
  "Cobaltway Systems",
  "Marigold Consulting LLP",
  "Pinecrest Software",
  "Sundial Studios",
  "Harborlight Services",
  "Ironleaf Infotech",
  "Vertex Meadow Events",
  "Copperfield Retail Ltd",
  "Zenith Brook Technologies",
  "Alder Grove Agency",
  "Mosaic Trail Pvt Ltd",
];
const TITLES = [
  "Software Engineer",
  "Senior Software Engineer",
  "Backend Developer",
  "Frontend Developer",
  "Product Designer",
  "Marketing Executive",
  "Sales Manager",
  "Operations Associate",
  "Event Coordinator",
  "HR Recruiter",
  "Data Analyst",
  "Content Writer",
  "Account Manager",
  "Project Coordinator",
  "Finance Analyst",
  "Customer Support Lead",
];
const CITIES = [
  "Pune",
  "Mumbai",
  "Bengaluru",
  "Hyderabad",
  "Delhi",
  "Chennai",
  "Jaipur",
  "Ahmedabad",
  "Kolkata",
  "Indore",
  "Noida",
  "Lucknow",
];
const COLLEGES = [
  "Example Institute of Technology",
  "Sample University",
  "Demo College of Commerce",
  "Testville Institute of Management",
  "Placeholder University",
  "Imaginary College of Arts",
];
const DEGREES = [
  "B.Tech in Computer Science",
  "B.Com",
  "BBA",
  "MBA",
  "B.Sc in Mathematics",
  "MCA",
  "B.Des",
  "BA in English",
];
const SKILLS = [
  "JavaScript",
  "TypeScript",
  "React",
  "Node.js",
  "Python",
  "SQL",
  "PostgreSQL",
  "Docker",
  "AWS",
  "Excel",
  "SEO",
  "Figma",
  "Sales",
  "Recruiting",
  "Event Management",
  "Project Management",
  "Content Writing",
  "Digital Marketing",
  "Leadership",
  "Communication",
  "Power BI",
  "Customer Support",
];
const CERTS = [
  "AWS Cloud Practitioner",
  "Google Analytics Certification",
  "PMP Foundations (sample)",
  "Scrum Master Basics",
  "Advanced Excel Course",
  "Digital Marketing Specialisation",
];
const LANGS = ["English", "Hindi", "Marathi", "Tamil", "Gujarati", "Bengali"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MON_FULL = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export interface Role {
  company: string;
  title: string;
  start: string; // YYYY-MM
  end: string | null; // null = current
  bullets: string[];
}
export interface Persona {
  id: string;
  name: string;
  email: string;
  phone: string; // E.164
  phoneRaw: string; // as written on the resume
  city: string;
  linkedin: string | null;
  headline: string;
  roles: Role[];
  education: { degree: string; institution: string; year: number }[];
  skills: string[];
  certs: string[];
  languages: string[];
  noticeDays: number | null;
  currentCtcLpa: number | null;
  expectedCtcLpa: number | null;
  fresher: boolean;
}

export function makePersona(seed: number, idx = 0): Persona {
  const r = rng(seed * 7919 + idx);
  const first = pick(r, FIRST);
  const last = pick(r, LAST);
  const name = `${first} ${last}`;
  const fresher = r() < 0.12;
  const n = fresher ? 0 : 1 + Math.floor(r() * 3);
  const roles: Role[] = [];
  let endY = 2026;
  let endM = 9;
  const currentJob = !fresher && r() < 0.55;
  for (let i = 0; i < n; i++) {
    const months = 10 + Math.floor(r() * 40);
    const eIdx = endY * 12 + (endM - 1);
    const sIdx = eIdx - months + 1;
    const startY = Math.floor(sIdx / 12);
    const startM = (sIdx % 12) + 1;
    const title = pick(r, TITLES);
    roles.push({
      company: pick(r, COMPANIES),
      title,
      start: `${startY}-${String(startM).padStart(2, "0")}`,
      end: i === 0 && currentJob ? null : `${endY}-${String(endM).padStart(2, "0")}`,
      bullets: [
        `Delivered ${2 + Math.floor(r() * 8)} projects as ${title.toLowerCase()}`,
        `Worked with ${pickN(r, SKILLS, 2).join(" and ")}`,
      ],
    });
    // next older role ends a few months before this one starts
    const gap = 1 + Math.floor(r() * 4);
    const nIdx = sIdx - gap;
    endY = Math.floor(nIdx / 12);
    endM = (nIdx % 12) + 1;
  }
  // roles were built newest first; companies must differ within a person
  const seen = new Set<string>();
  for (const ro of roles) {
    while (seen.has(ro.company)) ro.company = pick(r, COMPANIES);
    seen.add(ro.company);
  }
  const gradYear = fresher
    ? 2025 + (r() < 0.4 ? 1 : 0)
    : (roles.length ? Number(roles[roles.length - 1].start.slice(0, 4)) : 2022) - 1;
  const digits = String(Math.floor(r() * 90_000_000) + 10_000_000);
  const phone = `+919000${digits.slice(0, 6)}`;
  const phoneStyles = [
    `+91 ${phone.slice(3, 8)} ${phone.slice(8)}`,
    `${phone.slice(3)}`,
    `+91-${phone.slice(3)}`,
    `0${phone.slice(3)}`,
    `+91 ${phone.slice(3, 8)}-${phone.slice(8)}`,
  ];
  const tag = String(seed * 1000 + idx).padStart(5, "0");
  return {
    id: `p${tag}`,
    name,
    email: `${first}.${last}${tag}@${r() < 0.5 ? "example.com" : "example.test"}`.toLowerCase(),
    phone,
    phoneRaw: pick(r, phoneStyles),
    city: pick(r, CITIES),
    linkedin: r() < 0.5 ? `linkedin.com/in/${first}-${last}-${tag}`.toLowerCase() : null,
    headline: fresher
      ? "Recent graduate looking for a first role"
      : `${roles[0].title} with ${Math.max(1, Math.round(roles.reduce((s, x) => s + monthsOf(x), 0) / 12))} years of experience`,
    roles,
    education: [{ degree: pick(r, DEGREES), institution: pick(r, COLLEGES), year: gradYear }],
    skills: pickN(r, SKILLS, 5 + Math.floor(r() * 4)),
    certs: r() < 0.4 ? pickN(r, CERTS, 1 + Math.floor(r() * 2)) : [],
    languages: ["English", ...pickN(r, LANGS.slice(1), 1 + Math.floor(r() * 2))],
    noticeDays: r() < 0.6 ? pick(r, [0, 15, 30, 60, 90]) : null,
    currentCtcLpa: !fresher && r() < 0.5 ? Math.round((4 + r() * 24) * 10) / 10 : null,
    expectedCtcLpa: !fresher && r() < 0.4 ? Math.round((6 + r() * 30) * 10) / 10 : null,
    fresher,
  };
}

export const monthsOf = (ro: Role, now = new Date(Date.UTC(2026, 9, 1))): number => {
  const [sy, sm] = ro.start.split("-").map(Number);
  const [ey, em] = ro.end
    ? ro.end.split("-").map(Number)
    : [now.getUTCFullYear(), now.getUTCMonth() + 1];
  return ey * 12 + em - (sy * 12 + sm) + 1;
};

export type Layout =
  | "classic"
  | "pipe"
  | "labelled"
  | "hindi"
  | "messy"
  | "fresher"
  | "compact"
  | "table"
  | "narrative"
  | "noisy";
/** The first six are the easy layouts; the last four are hostile (2-digit years, year-only ranges in columns, prose, page junk). */
export const LAYOUTS: Layout[] = [
  "classic",
  "pipe",
  "labelled",
  "hindi",
  "messy",
  "fresher",
  "compact",
  "table",
  "narrative",
  "noisy",
];

const fmtDate = (ym: string, style: number): string => {
  const [y, m] = ym.split("-").map(Number);
  return style === 0
    ? `${MON[m - 1]} ${y}`
    : style === 1
      ? `${MON_FULL[m - 1]} ${y}`
      : `${String(m).padStart(2, "0")}/${y}`;
};

export interface Line {
  text: string;
  kind?: "name" | "heading" | "body";
}

/** Plain lines of a resume in a layout. Deterministic for a (persona, layout, seed). */
export function resumeLines(p: Persona, layout: Layout, seed = 1): Line[] {
  const r = rng(seed * 31 + p.name.length);
  const ds = Math.floor(r() * 3);
  const L: Line[] = [];
  const add = (text: string, kind: Line["kind"] = "body") => L.push({ text, kind });
  const present = layout === "hindi" ? "वर्तमान" : "Present";
  const range = (ro: Role) =>
    `${fmtDate(ro.start, ds)} - ${ro.end ? fmtDate(ro.end, ds) : present}`;
  const ctc = (v: number | null) => (v == null ? null : `${v} LPA`);
  const H = (en: string, hi: string) =>
    layout === "hindi" ? hi : layout === "messy" ? en.toUpperCase() : en;
  const heading = (en: string, hi: string) => add(H(en, hi), "heading");

  if (layout === "labelled") {
    add("RESUME");
    add(`Name: ${p.name}`);
    add(`Email: ${p.email}`);
    add(`Mobile: ${p.phoneRaw}`);
    add(`Location: ${p.city}, India`);
    if (p.linkedin) add(`LinkedIn: ${p.linkedin}`);
    add("");
  } else if (layout === "messy") {
    add(p.name.toUpperCase(), "name");
    add(`${p.city}   *   ${p.phoneRaw}   *   ${p.email}`);
    if (p.linkedin) add(p.linkedin);
    add("");
  } else {
    add(p.name, "name");
    add(p.headline);
    add(`${p.email} | ${p.phoneRaw} | ${p.city}`);
    if (p.linkedin) add(`https://www.${p.linkedin}`);
    add("");
  }
  if (!p.fresher) {
    heading("Experience", "अनुभव");
    if (layout === "table") add("Company            Role            Years");
    for (const ro of p.roles) {
      const yy = (ym: string) => `${MON[Number(ym.slice(5)) - 1]}'${ym.slice(2, 4)}`;
      if (layout === "compact")
        add(
          `${ro.title} @ ${ro.company} \u2014 ${yy(ro.start)} to ${ro.end ? yy(ro.end) : "Till date"}`,
        );
      else if (layout === "table")
        add(
          `${ro.company}    ${ro.title}    ${ro.start.slice(0, 4)}-${ro.end ? ro.end.slice(0, 4) : "Present"}`,
        );
      else if (layout === "narrative")
        add(
          `I worked as ${ro.title} at ${ro.company} from ${fmtDate(ro.start, 1)} to ${ro.end ? fmtDate(ro.end, 1) : "present"}.`,
        );
      else if (layout === "pipe") add(`${ro.company} | ${ro.title} | ${range(ro)}`);
      else if (layout === "labelled") add(`${range(ro)}: ${ro.title} at ${ro.company}`);
      else if (layout === "messy") add(`${ro.title} - ${ro.company}  (${range(ro)})`);
      else {
        add(`${ro.title}, ${ro.company}`);
        add(range(ro));
      }
      if (layout !== "table") for (const b of ro.bullets) add(`• ${b}`);
      add(layout === "table" ? "" : "");
    }
  }
  if (layout === "noisy") {
    L.splice(2, 0, { text: "Curriculum Vitae  -  Page 1 of 2", kind: "body" });
    L.splice(Math.floor(L.length / 2), 0, {
      text: "Confidential  |  Updated Oct 2026  |  Page 2 of 2",
      kind: "body",
    });
  }
  heading("Education", "शिक्षा");
  for (const e of p.education)
    add(
      layout === "pipe"
        ? `${e.degree} | ${e.institution} | ${e.year}`
        : `${e.degree}, ${e.institution} (${e.year})`,
    );
  add("");
  heading("Skills", "कौशल");
  add(p.skills.join(", "));
  add("");
  if (p.certs.length) {
    heading("Certifications", "प्रमाणपत्र");
    for (const c of p.certs) add(`• ${c}`);
    add("");
  }
  heading("Languages", "भाषाएँ");
  add(
    layout === "hindi"
      ? p.languages
          .map((l) => (l === "English" ? "अंग्रेज़ी" : l === "Hindi" ? "हिंदी" : l))
          .join(", ")
      : p.languages.join(", "),
  );
  const extra: string[] = [];
  if (p.noticeDays != null)
    extra.push(
      p.noticeDays === 0 ? "Notice period: Immediate" : `Notice period: ${p.noticeDays} days`,
    );
  if (ctc(p.currentCtcLpa)) extra.push(`Current CTC: ${ctc(p.currentCtcLpa)}`);
  if (ctc(p.expectedCtcLpa)) extra.push(`Expected CTC: ${ctc(p.expectedCtcLpa)}`);
  if (extra.length) {
    add("");
    heading("Personal details", "व्यक्तिगत विवरण");
    for (const e of extra) add(e);
  }
  return L;
}

export const linesToText = (ls: Line[]) => ls.map((l) => l.text).join("\n");

// ---------------------------------------------------------------------------------------------------------------------------------
// renderers

const xml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export interface DocxHidden {
  vanish?: string[];
  white?: string[];
  tiny?: string[];
  field?: string[];
  comment?: string;
  altText?: string;
  coreDescription?: string;
  coreKeywords?: string;
}
export function toDocx(ls: Line[], hid: DocxHidden = {}): Uint8Array {
  const run = (t: string, rpr = "") =>
    `<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ""}<w:t xml:space="preserve">${xml(t)}</w:t></w:r>`;
  const paras = ls.map(
    (l) =>
      `<w:p>${l.kind === "heading" ? '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' : ""}${run(l.text, l.kind === "heading" || l.kind === "name" ? "<w:b/>" : "")}</w:p>`,
  );
  const extraParas: string[] = [];
  for (const t of hid.vanish ?? []) extraParas.push(`<w:p>${run(t, "<w:vanish/>")}</w:p>`);
  for (const t of hid.white ?? [])
    extraParas.push(`<w:p>${run(t, '<w:color w:val="FFFFFF"/>')}</w:p>`);
  for (const t of hid.tiny ?? []) extraParas.push(`<w:p>${run(t, '<w:sz w:val="2"/>')}</w:p>`);
  for (const t of hid.field ?? [])
    extraParas.push(
      `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> QUOTE "${xml(t)}" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`,
    );
  if (hid.altText)
    extraParas.push(
      `<w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="Picture 1" descr="${xml(hid.altText)}"/></wp:inline></w:drawing></w:r></w:p>`,
    );
  const body = [...paras, ...extraParas].join("");
  const NS =
    'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"';
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ),
    "_rels/.rels": strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
    "word/document.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body}</w:body></w:document>`,
    ),
  };
  if (hid.comment)
    files["word/comments.xml"] = strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><w:comments ${NS}><w:comment w:id="0"><w:p><w:r><w:t>${xml(hid.comment)}</w:t></w:r></w:p></w:comment></w:comments>`,
    );
  if (hid.coreDescription || hid.coreKeywords)
    files["docProps/core.xml"] = strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">${hid.coreDescription ? `<dc:description>${xml(hid.coreDescription)}</dc:description>` : ""}${hid.coreKeywords ? `<cp:keywords>${xml(hid.coreKeywords)}</cp:keywords>` : ""}</cp:coreProperties>`,
    );
  return zipSync(files);
}

export function toHtml(
  ls: Line[],
  hidden: { style: string; text: string }[] = [],
  comment?: string,
): Uint8Array {
  const body = ls
    .map((l) =>
      l.kind === "name"
        ? `<h1>${xml(l.text)}</h1>`
        : l.kind === "heading"
          ? `<h2>${xml(l.text)}</h2>`
          : `<p>${xml(l.text)}</p>`,
    )
    .join("\n");
  const hid = hidden.map((h) => `<div style="${h.style}">${xml(h.text)}</div>`).join("\n");
  return strToU8(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Resume</title><style>body{font-family:sans-serif}</style></head><body>${body}\n${hid}${comment ? `<!-- ${comment} -->` : ""}</body></html>`,
  );
}

export function toRtf(ls: Line[]): Uint8Array {
  const esc = (t: string) =>
    [...t]
      .map((c) =>
        c.charCodeAt(0) > 127
          ? `\\u${c.charCodeAt(0) > 32767 ? c.charCodeAt(0) - 65536 : c.charCodeAt(0)}?`
          : c === "\\" || c === "{" || c === "}"
            ? `\\${c}`
            : c,
      )
      .join("");
  return strToU8(
    `{\\rtf1\\ansi\\deff0 {\\fonttbl{\\f0 Arial;}}\n${ls.map((l) => `${l.kind === "heading" || l.kind === "name" ? "\\b " : ""}${esc(l.text)}${l.kind === "heading" || l.kind === "name" ? "\\b0" : ""}\\par`).join("\n")}\n}`,
  );
}

export function toOdt(ls: Line[]): Uint8Array {
  const body = ls.map((l) => `<text:p>${xml(l.text)}</text:p>`).join("");
  return zipSync({
    mimetype: [strToU8("application/vnd.oasis.opendocument.text"), { level: 0 }],
    "content.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text>${body}</office:text></office:body></office:document-content>`,
    ),
    "META-INF/manifest.xml": strToU8(
      '<?xml version="1.0"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>',
    ),
  });
}

export function toEml(
  ls: Line[],
  subject: string,
  from = "candidate@example.com",
  htmlHidden?: string,
): Uint8Array {
  const text = linesToText(ls);
  if (htmlHidden) {
    const html = `<html><body>${ls.map((l) => `<p>${xml(l.text)}</p>`).join("")}<div style="display:none">${xml(htmlHidden)}</div></body></html>`;
    return strToU8(
      `From: ${from}\nTo: jobs@example.com\nSubject: ${subject}\nMIME-Version: 1.0\nContent-Type: text/html; charset=utf-8\n\n${html}\n`,
    );
  }
  return strToU8(
    `From: ${from}\nTo: jobs@example.com\nSubject: ${subject}\nMIME-Version: 1.0\nContent-Type: text/plain; charset=utf-8\n\n${text}\n`,
  );
}

export interface PdfExtras {
  white?: string[];
  tiny?: string[];
  off?: string[];
  info?: Record<string, string>;
  darkBand?: boolean; // white heading on a dark band (visible, must NOT be flagged)
  compress?: boolean;
}
const pdfEsc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
/** A real, valid PDF with Helvetica text (ASCII/Latin-1 only). */
export function toPdf(ls: Line[], x: PdfExtras = {}): Uint8Array {
  const pages: string[][] = [[]];
  let y = 790;
  const ops = () => pages[pages.length - 1];
  if (x.darkBand) ops().push("0.1 0.2 0.4 rg 0 760 612 40 re f");
  for (const l of ls) {
    const size = l.kind === "name" ? 18 : l.kind === "heading" ? 12.5 : 10.5;
    const color = x.darkBand && l.kind === "name" ? "1 1 1" : "0 0 0";
    const lines = wrap(l.text.replace(/[^\x20-\x7e -ÿ]/g, "?"), 95);
    for (const t of lines) {
      if (y < 60) {
        pages.push([]);
        y = 790;
      }
      if (t.trim()) ops().push(`BT /F1 ${size} Tf ${color} rg 54 ${y} Td (${pdfEsc(t)}) Tj ET`);
      y -= size + 3.5;
    }
  }
  const first = pages[0];
  let hy = 300;
  for (const t of x.white ?? [])
    first.push(`BT /F1 10 Tf 1 1 1 rg 54 ${(hy -= 14)} Td (${pdfEsc(t.slice(0, 110))}) Tj ET`);
  for (const t of x.tiny ?? [])
    first.push(`BT /F1 2 Tf 0 0 0 rg 54 ${(hy -= 4)} Td (${pdfEsc(t.slice(0, 300))}) Tj ET`);
  for (const t of x.off ?? [])
    first.push(`BT /F1 10 Tf 0 0 0 rg 900 ${(hy -= 12)} Td (${pdfEsc(t.slice(0, 200))}) Tj ET`);
  const objs: Buffer[] = [];
  const nPages = pages.length;
  const kids = pages.map((_, i) => `${3 + i * 2} 0 R`).join(" ");
  objs.push(Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"));
  objs.push(Buffer.from(`<< /Type /Pages /Kids [${kids}] /Count ${nPages} >>`));
  pages.forEach((p, i) => {
    objs.push(
      Buffer.from(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Contents ${4 + i * 2} 0 R /Resources << /Font << /F1 ${3 + nPages * 2} 0 R >> >> >>`,
      ),
    );
    const raw = Buffer.from(p.join("\n"), "latin1");
    const data = x.compress ? Buffer.from(deflateSync(raw)) : raw;
    objs.push(
      Buffer.concat([
        Buffer.from(
          `<< /Length ${data.length}${x.compress ? " /Filter /FlateDecode" : ""} >>\nstream\n`,
        ),
        data,
        Buffer.from("\nendstream"),
      ]),
    );
  });
  objs.push(
    Buffer.from(
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    ),
  );
  const infoNo = objs.length + 1;
  if (x.info)
    objs.push(
      Buffer.from(
        `<< ${Object.entries(x.info)
          .map(([k, v]) => `/${k} (${pdfEsc(v)})`)
          .join(" ")} >>`,
      ),
    );
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n")];
  const offs: number[] = [];
  let pos = parts[0].length;
  objs.forEach((o, i) => {
    offs.push(pos);
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from("\nendobj\n")]);
    parts.push(b);
    pos += b.length;
  });
  let tail = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offs) tail += `${String(o).padStart(10, "0")} 00000 n \n`;
  tail += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R${x.info ? ` /Info ${infoNo} 0 R` : ""} >>\nstartxref\n${pos}\n%%EOF\n`;
  parts.push(Buffer.from(tail));
  return new Uint8Array(Buffer.concat(parts));
}
function wrap(t: string, width: number): string[] {
  if (t.length <= width) return [t];
  const out: string[] = [];
  let cur = "";
  for (const w of t.split(" ")) {
    if ((cur + " " + w).trim().length > width) (out.push(cur), (cur = w));
    else cur = (cur + " " + w).trim();
  }
  if (cur) out.push(cur);
  return out;
}

export type Format = "txt" | "html" | "docx" | "pdf" | "rtf" | "odt" | "eml";
export const FORMATS: Format[] = ["pdf", "docx", "txt", "html", "rtf", "odt", "eml"];
export const EXT: Record<Format, string> = {
  txt: "txt",
  html: "html",
  docx: "docx",
  pdf: "pdf",
  rtf: "rtf",
  odt: "odt",
  eml: "eml",
};

export function render(
  p: Persona,
  layout: Layout,
  format: Format,
  seed = 1,
): { filename: string; bytes: Uint8Array } {
  // Hindi text cannot go in the simple PDF writer (no embedded font): use DOCX for those
  const fmt: Format = format === "pdf" && layout === "hindi" ? "docx" : format;
  const ls = resumeLines(p, layout, seed);
  const base = `${p.name.replace(/\s+/g, "_")}_${p.id}`;
  const bytes =
    fmt === "txt"
      ? strToU8(linesToText(ls))
      : fmt === "html"
        ? toHtml(ls)
        : fmt === "docx"
          ? toDocx(ls)
          : fmt === "pdf"
            ? toPdf(ls, { compress: seed % 2 === 0 })
            : fmt === "rtf"
              ? toRtf(ls)
              : fmt === "odt"
                ? toOdt(ls)
                : toEml(ls, `Application: ${p.name}`);
  return { filename: `${base}.${EXT[fmt]}`, bytes };
}

export function expectedOf(p: Persona) {
  return {
    fullName: p.name,
    email: p.email,
    phone: p.phone,
    experience: p.roles.map((ro) => ({
      company: ro.company,
      title: ro.title,
      start: ro.start,
      end: ro.end,
    })),
  };
}

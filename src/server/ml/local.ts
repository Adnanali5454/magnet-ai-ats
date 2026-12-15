/* eslint-disable @typescript-eslint/no-unused-expressions */
/**
 * Built-in reader used when MAGNET_ML_URL is not set (local development, demos, CI). It reads plain text, HTML, e-mail, RTF, ODT, DOCX and PDFs
 * made with simple fonts, and finds hidden text in them, with the same output shape as the magnet-ml container. It cannot do OCR (photos,
 * scanned PDFs), legacy DOC, or PDFs with embedded CID fonts or compressed object streams: those throw MlNeedsEngineError and the item waits
 * for the container. Production should always run magnet-ml (Docling, Tesseract, LibreOffice): this file is the fallback, not the product.
 */
import { inflateSync } from "node:zlib";
import { unzipSync } from "fflate";
import { decodeText, sniff } from "../intake/filetype";
import { scanText } from "../intake/security";
import {
  MlNeedsEngineError,
  MlUnprocessableError,
  type MlClient,
  type MlHealth,
  type MlHiddenFinding,
  type MlLayoutBlock,
  type MlParseRequest,
  type MlParseResult,
  type MlRedactRequest,
  type MlRedactResult,
  type MlScanRequest,
  type MlScanResult,
} from "./client";

const MAX_BYTES = 25 * 1024 * 1024;
const MAX_UNPACKED = 200 * 1024 * 1024;

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decodeEntities = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const cp = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : m;
    }
    return ENT[e.toLowerCase()] ?? m;
  });

type Hid = MlHiddenFinding;
const hid = (kind: string, text: string, page: number | null = null, detail = ""): Hid => ({
  kind,
  text: text.trim().slice(0, 4000),
  page,
  detail,
});

// ------------------------------------------------------------------ plain formats

function parseHtml(raw: string): { text: string; hidden: Hid[] } {
  const hidden: Hid[] = [];
  let h = raw.replace(/<!--([\s\S]*?)-->/g, (_m, c: string) => {
    if (c.trim()) hidden.push(hid("html_hidden", c, null, "HTML comment"));
    return " ";
  });
  h = h.replace(/<(script|style|noscript|template|head|title)\b[\s\S]*?<\/\1>/gi, " ");
  const HIDE =
    /display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*(?:0|[0-3](?:\.\d+)?(?:px|pt))|opacity\s*:\s*0(?:\.0+)?\b|(?:left|top|text-indent)\s*:\s*-\d{3,}|color\s*:\s*(?:#fff(?:fff)?|white|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\))\b/i;
  // remove each element that hides itself (style or hidden attribute), including everything inside it
  const openRx = /<([a-z][a-z0-9]*)\b([^>]*)>/gi;
  for (let guard = 0; guard < 500; guard++) {
    let hit: { start: number; end: number; why: string; openEnd: number } | null = null;
    openRx.lastIndex = 0;
    for (let m = openRx.exec(h); m; m = openRx.exec(h)) {
      const attrs = m[2];
      const style = /style\s*=\s*"([^"]*)"|style\s*=\s*'([^']*)'/i.exec(attrs);
      const hides =
        /(^|\s)hidden(\s|=|$)|aria-hidden\s*=\s*["']true/i.test(attrs) ||
        (style && HIDE.test(style[1] ?? style[2] ?? ""));
      if (!hides || /\/\s*$/.test(attrs) || /^(br|img|meta|link|input|hr)$/i.test(m[1])) continue;
      const rx = new RegExp(`<(/?)${m[1]}\\b[^>]*>`, "gi");
      rx.lastIndex = m.index + m[0].length;
      let depth = 1;
      let end = -1;
      for (let c = rx.exec(h); c; c = rx.exec(h)) {
        depth += c[1] ? -1 : 1;
        if (depth === 0) {
          end = c.index + c[0].length;
          break;
        }
      }
      hit = {
        start: m.index,
        end: end < 0 ? h.length : end,
        why: (style?.[1] ?? style?.[2] ?? "hidden attribute").slice(0, 80),
        openEnd: m.index + m[0].length,
      };
      break;
    }
    if (!hit) break;
    const t = decodeEntities(h.slice(hit.openEnd, hit.end).replace(/<[^>]+>/g, " ")).replace(
      /\s+/g,
      " ",
    );
    if (t.trim()) hidden.push(hid("html_hidden", t, null, hit.why));
    h = h.slice(0, hit.start) + " " + h.slice(hit.end);
  }
  const text = decodeEntities(
    h.replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, "\n").replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, hidden };
}

function decodeQuotedPrintable(s: string): string {
  const bytes = Buffer.from(
    s
      .replace(/=\r?\n/g, "")
      .replace(/=([0-9A-F]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16))),
    "latin1",
  );
  return bytes.toString("utf8");
}

function parseEml(raw: string): {
  text: string;
  hidden: Hid[];
  metadata: Record<string, string>;
  attachments: NonNullable<MlParseResult["attachments"]>;
} {
  const [headRaw, ...rest] = raw.replace(/\r\n/g, "\n").split("\n\n");
  const head = headRaw.replace(/\n[ \t]+/g, " ");
  const hdr = (n: string) => new RegExp(`^${n}:\\s*(.*)$`, "im").exec(head)?.[1]?.trim();
  const metadata: Record<string, string> = {};
  for (const k of ["subject", "from", "date"]) {
    const v = hdr(k);
    if (v) metadata[k] = v.slice(0, 300);
  }
  const attachments: NonNullable<MlParseResult["attachments"]> = [];
  const ctype = hdr("content-type") ?? "text/plain";
  const body = rest.join("\n\n");
  const boundary = /boundary="?([^";]+)"?/i.exec(ctype)?.[1];
  const decodePart = (partHead: string, partBody: string) => {
    const cte = /content-transfer-encoding:\s*(\S+)/i.exec(partHead)?.[1]?.toLowerCase();
    if (cte === "base64") return Buffer.from(partBody.replace(/\s+/g, ""), "base64");
    if (cte === "quoted-printable") return Buffer.from(decodeQuotedPrintable(partBody), "utf8");
    return Buffer.from(partBody, "utf8");
  };
  let text = "";
  let hidden: Hid[] = [];
  if (boundary) {
    for (const part of body.split(`--${boundary}`)) {
      const [ph, ...pb] = part.replace(/^\n/, "").split("\n\n");
      if (!pb.length) continue;
      const pHead = ph.replace(/\n[ \t]+/g, " ");
      const pType = /content-type:\s*([^;\s]+)/i.exec(pHead)?.[1]?.toLowerCase() ?? "text/plain";
      const fname =
        /filename\*?="?([^";]+)"?/i.exec(pHead)?.[1] ?? /name="?([^";]+)"?/i.exec(pHead)?.[1];
      const data = decodePart(pHead, pb.join("\n\n"));
      if (fname || /attachment/i.test(pHead)) {
        if (data.length)
          attachments.push({
            filename: fname ?? "attachment",
            contentType: pType,
            dataBase64: data.toString("base64"),
          });
      } else if (pType === "text/plain" && !text) text = data.toString("utf8");
      else if (pType === "text/html" && !text) {
        const h = parseHtml(data.toString("utf8"));
        text = h.text;
        hidden = h.hidden;
      }
    }
  } else if (/text\/html/i.test(ctype)) {
    const h = parseHtml(decodePart(head, body).toString("utf8"));
    text = h.text;
    hidden = h.hidden;
  } else text = decodePart(head, body).toString("utf8");
  return { text: text.trim(), hidden, metadata, attachments: attachments.slice(0, 10) };
}

function parseRtf(raw: string): string {
  let s = raw.replace(/\{\\\*[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g, "");
  s = s.replace(/\\'([0-9a-f]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
  s = s.replace(/\\u(-?\d+)\??/g, (_m, n: string) =>
    String.fromCharCode(Number(n) < 0 ? Number(n) + 65536 : Number(n)),
  );
  s = s.replace(/\\(par|line|sect|page)\b ?/g, "\n").replace(/\\tab\b ?/g, "\t");
  s = s
    .replace(/\\[a-z]+-?\d* ?/gi, "")
    .replace(/\\([{}\\])/g, "$1")
    .replace(/[{}]/g, "");
  return s
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ------------------------------------------------------------------ ZIP based formats

function unzipSafe(buf: Uint8Array, want: (name: string) => boolean): Record<string, Uint8Array> {
  let total = 0;
  const out = unzipSync(buf, {
    filter: (f) => {
      total += f.originalSize;
      if (total > MAX_UNPACKED)
        throw new MlUnprocessableError("The document is too large when unpacked", "too_large");
      return want(f.name) && f.originalSize < 40 * 1024 * 1024;
    },
  });
  return out;
}
const utf8 = (u: Uint8Array | undefined) => (u ? Buffer.from(u).toString("utf8") : "");
const attr = (tag: string, name: string) => new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1];
const light = (hex?: string) => {
  if (!hex || !/^[0-9a-f]{6}$/i.test(hex)) return false;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.9;
};
const dark = (hex?: string) => {
  if (!hex || !/^[0-9a-f]{6}$/i.test(hex)) return false;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5;
};
const wText = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(`<w:${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</w:${tag}>`, "g"))]
    .map((m) => decodeEntities(m[1]))
    .join("");

function parseDocx(buf: Uint8Array): {
  text: string;
  hidden: Hid[];
  metadata: Record<string, string>;
  blocks: MlLayoutBlock[];
} {
  const files = unzipSafe(
    buf,
    (n) =>
      /^word\/(document|comments|footnotes|endnotes|header\d*|footer\d*)\.xml$/.test(n) ||
      /^docProps\/(core|custom|app)\.xml$/.test(n),
  );
  const doc = utf8(files["word/document.xml"]);
  if (!doc) throw new MlUnprocessableError("This is not a Word document", "unreadable");
  const hidden: Hid[] = [];
  const visible: string[] = [];
  const blocks: MlLayoutBlock[] = [];
  for (const pm of doc.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)) {
    const p = pm[0];
    const pShd = /<w:pPr>[\s\S]*?<w:shd\b([^>]*)\/?>/.exec(p);
    const pDark = !!pShd && dark(attr(pShd[1], "w:fill"));
    let line = "";
    for (const sm of p.matchAll(/<w:fldSimple\b([^>]*)>/g)) {
      const ins = decodeEntities(attr(sm[1], "w:instr") ?? "").trim();
      if (ins) hidden.push(hid("docx_field", ins, null, "simple field"));
    }
    for (const rm of p.matchAll(/<w:r[ >][\s\S]*?<\/w:r>/g)) {
      const r = rm[0];
      const instr = wText(r, "instrText").trim();
      if (instr) hidden.push(hid("docx_field", instr, null, "field code"));
      const del = wText(r, "delText").trim();
      if (del) hidden.push(hid("docx_deleted", del, null, "tracked deletion"));
      const t = wText(r, "t") + (/<w:tab\s*\/>/.test(r) ? "\t" : "");
      if (!t) continue;
      const rpr = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(r)?.[1] ?? "";
      let why = "";
      if (/<w:(vanish|webHidden|specVanish)\b/.test(rpr)) why = "hidden run (vanish)";
      const sz = /<w:sz\b[^>]*w:val="(\d+)"/.exec(rpr)?.[1];
      if (sz && Number(sz) < 8) why ||= `font size ${Number(sz) / 2} pt`;
      const col = /<w:color\b[^>]*w:val="([0-9a-fA-F]{6}|auto)"/.exec(rpr)?.[1];
      const rShd = /<w:shd\b([^>]*)\/?>/.exec(rpr);
      const darkBg = pDark || (!!rShd && dark(attr(rShd[1], "w:fill")));
      if (col && light(col) && !darkBg) why ||= "white text";
      if (why) hidden.push(hid("docx_hidden", t, null, why));
      else line += t;
    }
    for (const dm of p.matchAll(/<wp:docPr\b([^>]*)>/g)) {
      const alt = `${attr(dm[1], "descr") ?? ""} ${attr(dm[1], "title") ?? ""}`.trim();
      if (alt.length > 20)
        hidden.push(hid("alt_text", decodeEntities(alt), null, "picture alt text"));
    }
    const text = line.trim();
    if (text) {
      visible.push(text);
      blocks.push({
        page: 1,
        type: /<w:pStyle\b[^>]*w:val="[^"]*[Hh]eading/.test(p) ? "heading" : "paragraph",
        text: text.slice(0, 2000),
      });
    }
  }
  for (const part of ["word/comments.xml", "word/footnotes.xml", "word/endnotes.xml"]) {
    const x = utf8(files[part]);
    const t = [...x.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)]
      .map((m) => wText(m[0], "t"))
      .join(" ")
      .trim();
    if (t) hidden.push(hid("docx_comment", t, null, part.split("/")[1]));
  }
  for (const name of Object.keys(files).filter((n) => /^word\/(header|footer)\d*\.xml$/.test(n))) {
    const t = [...utf8(files[name]).matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)]
      .map((m) => wText(m[0], "t"))
      .join(" ")
      .trim();
    if (t) visible.push(t);
  }
  const metadata: Record<string, string> = {};
  for (const name of ["docProps/core.xml", "docProps/custom.xml", "docProps/app.xml"]) {
    for (const m of utf8(files[name]).matchAll(
      /<(?:dc:|cp:)?(description|subject|keywords|title|category|lpwstr|Comments|Company|Manager)\b[^>]*>([\s\S]*?)<\//g,
    )) {
      const v = decodeEntities(m[2]).trim();
      if (v) metadata[`${name.split("/")[1]}:${m[1]}`] = v.slice(0, 2000);
    }
  }
  return { text: visible.join("\n"), hidden, metadata, blocks };
}

function parseOdt(buf: Uint8Array): string {
  const files = unzipSafe(buf, (n) => n === "content.xml");
  const x = utf8(files["content.xml"]);
  return [...x.matchAll(/<text:(?:p|h)\b[^>]*>([\s\S]*?)<\/text:(?:p|h)>/g)]
    .map((m) =>
      decodeEntities(
        m[1]
          .replace(/<text:tab\/>/g, "\t")
          .replace(/<text:s\/>/g, " ")
          .replace(/<[^>]+>/g, ""),
      ).trim(),
    )
    .filter(Boolean)
    .join("\n");
}

// ------------------------------------------------------------------ PDF (simple fonts)

interface PdfObj {
  dict: string;
  stream?: Buffer;
}

export function readPdfObjects(s: string): Map<number, PdfObj> {
  const objs = new Map<number, PdfObj>();
  for (const m of s.matchAll(/(\d+)\s+(\d+)\s+obj\b([\s\S]*?)\bendobj/g)) {
    const body = m[3];
    const si = body.search(/\bstream\r?\n/);
    if (si < 0) {
      objs.set(Number(m[1]), { dict: body });
      continue;
    }
    const dict = body.slice(0, si);
    const start = si + body.slice(si).search(/\n/) + 1;
    const end = body.lastIndexOf("endstream");
    const declared = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict)?.[1];
    const raw = body.slice(start, end > start ? end : undefined);
    // trust the declared length (binary data may end in a line break); otherwise drop exactly one line break
    let data = Buffer.from(
      declared ? raw.slice(0, Number(declared)) : raw.replace(/\r?\n$/, ""),
      "latin1",
    );
    if (/\/FlateDecode/.test(dict)) {
      try {
        data = inflateSync(data);
      } catch {
        data = Buffer.alloc(0);
      }
    } else if (/\/Filter/.test(dict)) data = Buffer.alloc(0);
    objs.set(Number(m[1]), { dict, stream: data });
  }
  return objs;
}

interface PageScan {
  lines: string[];
  hidden: Hid[];
  hasCid: boolean;
}

function lum(c: number[]): number {
  if (c.length === 1) return c[0];
  if (c.length === 3) return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  if (c.length === 4)
    return (
      (1 - Math.min(1, c[0] + c[3])) * 0.2126 +
      (1 - Math.min(1, c[1] + c[3])) * 0.7152 +
      (1 - Math.min(1, c[2] + c[3])) * 0.0722
    );
  return 0;
}

export function tokenise(
  src: string,
): (string | number | { s: string } | { arr: (string | number)[] })[] {
  const out: (string | number | { s: string } | { arr: (string | number)[] })[] = [];
  let i = 0;
  const n = src.length;
  const readString = () => {
    let depth = 1;
    let r = "";
    i++;
    while (i < n && depth > 0) {
      const c = src[i];
      if (c === "\\") {
        const nx = src[i + 1];
        if (/[0-7]/.test(nx)) {
          let oct = nx;
          let k = 2;
          while (k < 4 && /[0-7]/.test(src[i + k] ?? "")) oct += src[i + k++];
          r += String.fromCharCode(parseInt(oct, 8));
          i += k;
          continue;
        }
        const map: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };
        if (nx === "\n") {
          i += 2;
          continue;
        }
        r += map[nx] ?? nx;
        i += 2;
        continue;
      }
      if (c === "(") depth++;
      if (c === ")") {
        depth--;
        if (depth === 0) break;
      }
      r += c;
      i++;
    }
    i++;
    return r;
  };
  while (i < n) {
    const c = src[i];
    if (/\s/.test(c)) i++;
    else if (c === "%") while (i < n && src[i] !== "\n" && src[i] !== "\r") i++;
    else if (c === "(") out.push({ s: readString() });
    else if (c === "<" && src[i + 1] === "<") {
      i += 2;
      let d = 1;
      while (i < n && d > 0) {
        if (src[i] === "<" && src[i + 1] === "<") (d++, (i += 2));
        else if (src[i] === ">" && src[i + 1] === ">") (d--, (i += 2));
        else i++;
      }
    } else if (c === "<") {
      const e = src.indexOf(">", i);
      const hx = src.slice(i + 1, e).replace(/\s+/g, "");
      let r = "";
      for (let k = 0; k < hx.length; k += 2)
        r += String.fromCharCode(parseInt(hx.slice(k, k + 2).padEnd(2, "0"), 16));
      out.push({ s: r });
      i = e + 1;
    } else if (c === "[") {
      i++;
      const arr: (string | number)[] = [];
      while (i < n && src[i] !== "]") {
        if (src[i] === "(") arr.push(readString());
        else if (src[i] === "<" && src[i + 1] !== "<") {
          const e = src.indexOf(">", i);
          const hx = src.slice(i + 1, e).replace(/\s+/g, "");
          let r = "";
          for (let k = 0; k < hx.length; k += 2)
            r += String.fromCharCode(parseInt(hx.slice(k, k + 2).padEnd(2, "0"), 16));
          arr.push(r);
          i = e + 1;
        } else if (/[-+.\d]/.test(src[i])) {
          const m = /^[-+]?\d*\.?\d+/.exec(src.slice(i, i + 20));
          if (m) (arr.push(Number(m[0])), (i += m[0].length));
          else i++;
        } else i++;
      }
      i++;
      out.push({ arr });
    } else if (c === "/") {
      const m = /^\/[^\s/<>[\](){}%]*/.exec(src.slice(i, i + 100))!;
      out.push(m[0]);
      i += m[0].length;
    } else if (/[-+.\d]/.test(c)) {
      const m = /^[-+]?\d*\.?\d+/.exec(src.slice(i, i + 24));
      if (m) {
        out.push(Number(m[0]));
        i += m[0].length;
      } else i++;
    } else {
      const m = /^[A-Za-z'"*]+/.exec(src.slice(i, i + 12));
      if (m) {
        out.push(m[0]);
        i += m[0].length;
      } else i++;
    }
  }
  return out;
}

export function scanPageContent(content: string, W: number, H: number, pageNo: number): PageScan {
  const toks = tokenise(content);
  const stack: (number | string | { s: string } | { arr: (string | number)[] })[] = [];
  let fill = [0];
  const gs: number[][] = [];
  const rects: { x: number; y: number; w: number; h: number; lum: number }[] = [];
  let lastRect: [number, number, number, number] | null = null;
  let size = 12;
  let leading = 0;
  let tlm = [1, 0, 0, 1, 0, 0];
  let tm = [1, 0, 0, 1, 0, 0];
  let tr = 0;
  let hasImage = false;
  let unreliableCm = false;
  const items: { text: string; x: number; y: number; size: number; fillLum: number; tr: number }[] =
    [];
  const nums = (k: number) => stack.slice(-k).map((v) => (typeof v === "number" ? v : 0));
  const show = (text: string) => {
    if (!text) return;
    const eff = Math.abs(size * (tm[3] || tm[0] || 1));
    items.push({ text, x: tm[4], y: tm[5], size: eff, fillLum: lum(fill), tr });
    tm[4] += text.length * eff * 0.5;
  };
  const td = (tx: number, ty: number) => {
    tlm = [
      tlm[0],
      tlm[1],
      tlm[2],
      tlm[3],
      tlm[4] + tx * tlm[0] + ty * tlm[2],
      tlm[5] + tx * tlm[1] + ty * tlm[3],
    ];
    tm = [...tlm];
  };
  for (const t of toks) {
    if (typeof t !== "string" || t.startsWith("/")) {
      stack.push(t);
      continue;
    }
    switch (t) {
      case "q":
        gs.push(fill);
        break;
      case "Q":
        fill = gs.pop() ?? fill;
        break;
      case "rg":
        fill = nums(3);
        break;
      case "g":
        fill = nums(1);
        break;
      case "k":
        fill = nums(4);
        break;
      case "sc":
      case "scn": {
        const ns = stack.filter((v) => typeof v === "number") as number[];
        if ([1, 3, 4].includes(ns.length)) fill = ns;
        break;
      }
      case "re":
        lastRect = nums(4) as [number, number, number, number];
        break;
      case "f":
      case "F":
      case "f*":
      case "B":
        if (lastRect)
          rects.push({
            x: lastRect[0],
            y: lastRect[1],
            w: lastRect[2],
            h: lastRect[3],
            lum: lum(fill),
          });
        lastRect = null;
        break;
      case "n":
      case "S":
      case "s":
        lastRect = null;
        break;
      case "cm": {
        const m = nums(6);
        if (!(m[0] === 1 && m[3] === 1 && m[4] === 0 && m[5] === 0 && m[1] === 0 && m[2] === 0))
          unreliableCm = true;
        break;
      }
      case "BT":
        tm = [1, 0, 0, 1, 0, 0];
        tlm = [1, 0, 0, 1, 0, 0];
        break;
      case "Tf":
        size = Number(stack[stack.length - 1]) || size;
        break;
      case "TL":
        leading = Number(stack[stack.length - 1]) || 0;
        break;
      case "Tr":
        tr = Number(stack[stack.length - 1]) || 0;
        break;
      case "Td": {
        const [a, b] = nums(2);
        td(a, b);
        break;
      }
      case "TD": {
        const [a, b] = nums(2);
        leading = -b;
        td(a, b);
        break;
      }
      case "Tm":
        tm = nums(6);
        tlm = [...tm];
        break;
      case "T*":
        td(0, -leading);
        break;
      case "Tj": {
        const s = stack[stack.length - 1];
        if (s && typeof s === "object" && "s" in s) show(s.s);
        break;
      }
      case "'":
      case '"': {
        td(0, -leading);
        const s = stack[stack.length - 1];
        if (s && typeof s === "object" && "s" in s) show(s.s);
        break;
      }
      case "TJ": {
        const a = stack[stack.length - 1];
        if (a && typeof a === "object" && "arr" in a) {
          let txt = "";
          for (const el of a.arr) txt += typeof el === "number" ? (el < -250 ? " " : "") : el;
          show(txt);
        }
        break;
      }
      case "Do":
        hasImage = true;
        break;
      default:
        break;
    }
    stack.length = 0;
  }
  const hidden: Hid[] = [];
  const lines: string[] = [];
  let prevY: number | null = null;
  let cur = "";
  const flush = () => {
    if (cur.trim()) lines.push(cur.trim());
    cur = "";
  };
  for (const it of items) {
    const text = Buffer.from(it.text, "latin1").toString("latin1");
    let why = "";
    if (it.size < 4) why = "tiny_text";
    else if (!unreliableCm && (it.x > W + 2 || it.x < -2 || it.y > H + 2 || it.y < -2))
      why = "off_page";
    else if (it.tr === 3 && !hasImage) why = "not_rendered";
    else if (it.fillLum > 0.9) {
      const onDark = rects.some(
        (r) =>
          it.x >= r.x - 1 &&
          it.x <= r.x + r.w + 1 &&
          it.y >= Math.min(r.y, r.y + r.h) - it.size &&
          it.y <= Math.max(r.y, r.y + r.h) + 1 &&
          r.lum < 0.5,
      );
      if (!onDark) why = "white_on_white";
    }
    if (why) {
      const last = hidden[hidden.length - 1];
      if (last && last.kind === why && last.page === pageNo) last.text += ` ${text}`;
      else hidden.push(hid(why, text, pageNo, `size ${it.size.toFixed(1)} pt`));
      continue;
    }
    if (prevY === null || Math.abs(it.y - prevY) > 1) flush();
    cur += (cur && !cur.endsWith(" ") ? " " : "") + text;
    prevY = it.y;
  }
  flush();
  return { lines, hidden, hasCid: false };
}

function parsePdfLite(buf: Buffer): {
  text: string;
  pages: number;
  hidden: Hid[];
  metadata: Record<string, string>;
  blocks: MlLayoutBlock[];
} {
  const s = buf.toString("latin1");
  if (/\/Encrypt\b/.test(s))
    throw new MlUnprocessableError("This PDF is password protected", "encrypted");
  if (/\/Type\s*\/ObjStm/.test(s))
    throw new MlNeedsEngineError(
      "This PDF uses compressed object streams: the parser service reads it",
    );
  const objs = readPdfObjects(s);
  if (/\/Subtype\s*\/Type0|\/Identity-H|\/CIDFontType/.test(s))
    throw new MlNeedsEngineError("This PDF uses embedded fonts: the parser service reads it");
  const pages = [...objs.entries()]
    .filter(([, o]) => /\/Type\s*\/Page(?![s\w])/.test(o.dict))
    .sort((a, b) => a[0] - b[0]);
  if (!pages.length)
    throw new MlNeedsEngineError("No readable pages found: the parser service reads it");
  const inherited = [...objs.values()]
    .map((o) => /\/MediaBox\s*\[([^\]]+)\]/.exec(o.dict)?.[1])
    .find(Boolean);
  const hidden: Hid[] = [];
  const blocks: MlLayoutBlock[] = [];
  const out: string[] = [];
  let anyText = false;
  pages.forEach(([, p], idx) => {
    const mb = (/\/MediaBox\s*\[([^\]]+)\]/.exec(p.dict)?.[1] ?? inherited ?? "0 0 612 792")
      .trim()
      .split(/\s+/)
      .map(Number);
    const W = (mb[2] ?? 612) - (mb[0] ?? 0);
    const H = (mb[3] ?? 792) - (mb[1] ?? 0);
    const refs = [
      ...(/\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/.exec(p.dict)?.[1] ?? "").matchAll(
        /(\d+)\s+\d+\s+R/g,
      ),
    ].map((m) => Number(m[1]));
    const content = refs.map((r) => objs.get(r)?.stream?.toString("latin1") ?? "").join("\n");
    const sc = scanPageContent(content, W, H, idx + 1);
    hidden.push(...sc.hidden);
    if (sc.lines.length) anyText = true;
    out.push(sc.lines.join("\n"));
    for (const l of sc.lines) blocks.push({ page: idx + 1, type: "text", text: l.slice(0, 2000) });
  });
  if (!anyText)
    throw new MlNeedsEngineError(
      "This PDF has no text layer: the parser service reads scans with OCR",
    );
  const metadata: Record<string, string> = {};
  const info = /\/Info\s+(\d+)\s+\d+\s+R/.exec(s);
  const infoDict = info ? objs.get(Number(info[1]))?.dict : undefined;
  if (infoDict) {
    for (const m of infoDict.matchAll(/\/(\w+)\s*\(((?:\\.|[^\\)])*)\)/g)) {
      const v = m[2].replace(/\\([()\\])/g, "$1").trim();
      if (v) metadata[m[1]] = v;
    }
  }
  return {
    text: out.join("\n\n").trim(),
    pages: pages.length,
    hidden,
    metadata,
    blocks: blocks.slice(0, 2000),
  };
}

// ------------------------------------------------------------------ the client

const PII = [
  ["EMAIL_ADDRESS", /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g],
  ["URL", /(?:https?:\/\/|www\.)\S+/g],
  ["IN_AADHAAR", /\b\d{4}\s?\d{4}\s?\d{4}\b/g],
  ["IN_PAN", /\b[A-Z]{5}\d{4}[A-Z]\b/g],
  ["PHONE_NUMBER", /(?:\+?\d{1,3}[\s-]?)?(?:\(?\d{3,5}\)?[\s-]?)?\d{3,5}[\s-]?\d{4,5}/g],
] as const;

export class LocalMlClient implements MlClient {
  async health(): Promise<MlHealth> {
    return { status: "ok", version: "local-reader" };
  }

  async parse(req: MlParseRequest): Promise<MlParseResult> {
    const t0 = Date.now();
    const buf = Buffer.from(req.dataBase64, "base64");
    if (!buf.length) throw new MlUnprocessableError("The file is empty", "empty");
    if (buf.length > MAX_BYTES)
      throw new MlUnprocessableError("The file is larger than 25 MB", "too_large");
    const sn = sniff(buf);
    let r: Omit<MlParseResult, "kind" | "contentType" | "ms" | "parser" | "ocr">;
    let parser = "local";
    switch (sn.kind) {
      case "txt":
        r = { text: decodeText(buf).trim(), pages: 1 };
        parser = "text";
        break;
      case "html": {
        const h = parseHtml(decodeText(buf));
        r = { text: h.text, pages: 1, hidden: h.hidden };
        parser = "html";
        break;
      }
      case "eml": {
        const e = parseEml(decodeText(buf));
        r = {
          text: e.text,
          pages: 1,
          hidden: e.hidden,
          metadata: e.metadata,
          attachments: e.attachments,
        };
        parser = "email";
        break;
      }
      case "rtf":
        r = { text: parseRtf(buf.toString("latin1")), pages: 1 };
        parser = "rtf";
        break;
      case "docx": {
        const d = parseDocx(buf);
        r = { text: d.text, pages: 1, hidden: d.hidden, metadata: d.metadata, layout: d.blocks };
        parser = "docx-xml";
        break;
      }
      case "odt":
        r = { text: parseOdt(buf), pages: 1 };
        parser = "odt-xml";
        break;
      case "pdf": {
        const p = parsePdfLite(buf);
        r = {
          text: p.text,
          pages: p.pages,
          hidden: p.hidden,
          metadata: p.metadata,
          layout: p.blocks,
        };
        parser = "pdf-lite";
        break;
      }
      case "image":
        throw new MlNeedsEngineError("Photos and scans need the parser service (OCR)");
      case "doc":
        throw new MlNeedsEngineError("Old Word (.doc) files need the parser service");
      default:
        throw new MlUnprocessableError("This file type is not supported", "unsupported");
    }
    return {
      ...r,
      text: r.text.replace(/\0/g, ""),
      kind: sn.kind,
      contentType: sn.mime,
      parser,
      ocr: false,
      ms: Date.now() - t0,
    };
  }

  async scan(req: MlScanRequest): Promise<MlScanResult> {
    return {
      flags: scanText(req.text).map((f) => ({
        kind: f.kind,
        patternId: f.patternId,
        channel: f.channel,
        excerpt: f.excerpt,
        score: f.score,
      })),
      llmGuard: false,
    };
  }

  async redact(req: MlRedactRequest): Promise<MlRedactResult> {
    const spans: { start: number; end: number; kind: string }[] = [];
    for (const [kind, rx] of PII) {
      for (const m of req.text.matchAll(rx)) {
        if (kind === "PHONE_NUMBER" && m[0].replace(/\D/g, "").length < 8) continue;
        const start = m.index ?? 0;
        if (!spans.some((s) => start < s.end && start + m[0].length > s.start))
          spans.push({ start, end: start + m[0].length, kind });
      }
    }
    spans.sort((a, b) => a.start - b.start);
    let out = "";
    let last = 0;
    for (const s of spans) {
      out += req.text.slice(last, s.start) + `<${s.kind}>`;
      last = s.end;
    }
    return { text: out + req.text.slice(last), entities: spans, engine: "regex" };
  }
}

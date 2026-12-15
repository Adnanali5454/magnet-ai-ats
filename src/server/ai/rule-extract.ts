/* eslint-disable no-misleading-character-class, no-useless-escape */
/**
 * Rule based resume extraction. It is the engine of the Mock AI provider (so the whole intake flow is demoable offline and testable without a key)
 * and the safety net when the real model fails. English and Hindi headings, Indian phone numbers, CTC in LPA. Pure functions, no I/O.
 * The real model returns the same ParsedResume shape; this file is only as good as its rules, and the eval report says how good that is.
 */
import { canonicalSkill, findSkillsInText, normaliseSkills } from "../../lib/skills-taxonomy";
import type { ParsedResume } from "./prompts";

export interface ExtractOptions {
  /** reference date for "present" roles; defaults to now */
  now?: Date;
}

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};
const MONTH_RX =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

const HEADINGS: Record<string, string[]> = {
  summary: [
    "summary",
    "professional summary",
    "profile",
    "objective",
    "career objective",
    "about me",
    "about",
    "सारांश",
    "उद्देश्य",
    "परिचय",
  ],
  experience: [
    "experience",
    "work experience",
    "professional experience",
    "employment",
    "employment history",
    "work history",
    "career history",
    "internships",
    "अनुभव",
    "कार्य अनुभव",
    "कार्यानुभव",
    "व्यावसायिक अनुभव",
  ],
  education: [
    "education",
    "academics",
    "academic background",
    "academic qualifications",
    "qualifications",
    "educational qualifications",
    "शिक्षा",
    "शैक्षणिक योग्यता",
    "शैक्षिक योग्यता",
  ],
  skills: [
    "skills",
    "technical skills",
    "key skills",
    "core skills",
    "core competencies",
    "skills and tools",
    "tools",
    "technologies",
    "कौशल",
    "तकनीकी कौशल",
    "मुख्य कौशल",
  ],
  certifications: [
    "certifications",
    "certificates",
    "licenses",
    "courses",
    "training",
    "प्रमाणपत्र",
    "प्रमाण पत्र",
    "प्रशिक्षण",
  ],
  languages: ["languages", "language skills", "भाषाएँ", "भाषाएं", "भाषा"],
  projects: ["projects", "key projects", "personal projects", "परियोजनाएँ", "परियोजनाएं"],
  other: [
    "interests",
    "hobbies",
    "references",
    "declaration",
    "personal details",
    "personal information",
    "achievements",
    "awards",
    "रुचियाँ",
    "संदर्भ",
    "घोषणा",
    "व्यक्तिगत विवरण",
    "उपलब्धियाँ",
  ],
};
const HEADING_LOOKUP = new Map<string, string>();
for (const [k, list] of Object.entries(HEADINGS)) for (const h of list) HEADING_LOOKUP.set(h, k);

const CITIES = [
  "Mumbai",
  "Pune",
  "Delhi",
  "New Delhi",
  "Noida",
  "Gurgaon",
  "Gurugram",
  "Bengaluru",
  "Bangalore",
  "Hyderabad",
  "Chennai",
  "Kolkata",
  "Ahmedabad",
  "Jaipur",
  "Lucknow",
  "Chandigarh",
  "Indore",
  "Bhopal",
  "Kochi",
  "Thiruvananthapuram",
  "Coimbatore",
  "Nagpur",
  "Surat",
  "Vadodara",
  "Patna",
  "Ranchi",
  "Bhubaneswar",
  "Goa",
  "Mysuru",
  "Mysore",
  "Nashik",
  "Thane",
  "Navi Mumbai",
  "Faridabad",
  "Ghaziabad",
  "Visakhapatnam",
  "Vijayawada",
  "Dehradun",
  "Guwahati",
  "Raipur",
  "Mangaluru",
  "Udaipur",
  "Jodhpur",
];
const CITY_HI: Record<string, string> = {
  मुंबई: "Mumbai",
  पुणे: "Pune",
  दिल्ली: "Delhi",
  जयपुर: "Jaipur",
  लखनऊ: "Lucknow",
  इंदौर: "Indore",
  भोपाल: "Bhopal",
  पटना: "Patna",
  नोएडा: "Noida",
  बेंगलुरु: "Bengaluru",
  हैदराबाद: "Hyderabad",
  कोलकाता: "Kolkata",
  अहमदाबाद: "Ahmedabad",
};
const LANGUAGES = [
  "English",
  "Hindi",
  "Marathi",
  "Tamil",
  "Telugu",
  "Kannada",
  "Malayalam",
  "Bengali",
  "Gujarati",
  "Punjabi",
  "Urdu",
  "Odia",
  "Assamese",
  "Sanskrit",
  "French",
  "German",
  "Spanish",
];
const LANG_HI: Record<string, string> = {
  हिंदी: "Hindi",
  हिन्दी: "Hindi",
  अंग्रेज़ी: "English",
  अंग्रेजी: "English",
  मराठी: "Marathi",
  तमिल: "Tamil",
  तेलुगु: "Telugu",
  गुजराती: "Gujarati",
  पंजाबी: "Punjabi",
  बंगाली: "Bengali",
};
const TITLE_WORDS =
  /\b(engineer|developer|manager|lead|analyst|designer|executive|associate|intern|trainee|consultant|officer|specialist|director|head|architect|coordinator|recruiter|writer|editor|producer|strategist|administrator|assistant|supervisor|representative|scientist|programmer|tester|technician|founder|owner|vp|president|sde|swe)\b|इंजीनियर|डेवलपर|मैनेजर|एग्जीक्यूटिव|एक्जीक्यूटिव|विश्लेषक|डिज़ाइनर|डिजाइनर|प्रबंधक|सहायक|अधिकारी|कोऑर्डिनेटर|इंटर्न/i;
const COMPANY_WORDS =
  /\b(pvt|private|ltd|limited|llp|inc|corp|corporation|technologies|technology|solutions|systems|labs|studio|studios|services|group|company|co\.|enterprises|consulting|agency|media|events|software|infotech|global|networks|ventures|works|digital)\b|प्राइवेट|लिमिटेड|टेक्नोलॉजीज|सॉल्यूशंस/i;
const SCHOOL_WORDS =
  /\b(university|college|institute|school|iit|nit|iiit|iim|academy|polytechnic|vidyalaya)\b|विश्वविद्यालय|कॉलेज|संस्थान|विद्यालय|महाविद्यालय/i;
const DEGREE_RX =
  /\b(b\.?\s?tech|b\.?\s?e\.?|b\.?\s?sc\.?|b\.?\s?com\.?|b\.?\s?ca|b\.?\s?a\.?|b\.?\s?b\.?\s?a|m\.?\s?tech|m\.?\s?sc\.?|m\.?\s?com\.?|m\.?\s?ca|m\.?\s?a\.?|mba|pgdm|ph\.?\s?d|diploma|bachelors?(?: of [a-z ]+)?|masters?(?: of [a-z ]+)?|12th|10th|hsc|ssc|b\.?\s?des|m\.?\s?des|llb|llm|ca|cs)\b|बी\.?\s?टेक|एम\.?\s?बी\.?\s?ए|बी\.?\s?कॉम|स्नातक|स्नातकोत्तर|डिप्लोमा/i;

export const E164 = /^\+[1-9]\d{7,14}$/;

/** Phone to E.164. India (+91) is the default country when the number has no country code. Returns null when it is not a phone number. */
export function toE164(raw: string, defaultCc = "91"): string | null {
  const s = raw.trim();
  const plus = s.startsWith("+");
  let d = s.replace(/\D+/g, "");
  if (!d) return null;
  if (d.startsWith("00")) return E164.test(`+${d.slice(2)}`) ? `+${d.slice(2)}` : null;
  if (plus) return E164.test(`+${d}`) ? `+${d}` : null;
  if (d.length === 10) return /^[6-9]/.test(d) || defaultCc !== "91" ? `+${defaultCc}${d}` : null;
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  if (d.length === 10 && /^[6-9]/.test(d)) return `+${defaultCc}${d}`;
  if (d.length === 12 && d.startsWith("91") && /^[6-9]/.test(d[2])) return `+${d}`;
  if (d.length >= 11 && d.length <= 14) return E164.test(`+${d}`) ? `+${d}` : null;
  return null;
}

const monthIndex = (y: number, m: number) => y * 12 + (m - 1);
const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;

interface Range {
  start: [number, number];
  end: [number, number] | null;
  index: number;
  length: number;
}

const RANGE_RX = new RegExp(
  `(?:(${MONTH_RX})[a-z]*\\.?,?\\s+|(\\d{1,2})[/.](?=\\d{4}))?((?:19|20)\\d{2})\\s*(?:-|–|—|to|till|until|से)\\s*(?:(?:(${MONTH_RX})[a-z]*\\.?,?\\s+|(\\d{1,2})[/.](?=\\d{4}))?((?:19|20)\\d{2})|(present|current|till date|till now|now|ongoing|today|आज तक|वर्तमान|अब तक))`,
  "i",
);

function findRange(line: string): Range | null {
  const m = RANGE_RX.exec(line);
  if (!m) return null;
  const mon = (name?: string, num?: string): number | undefined =>
    name
      ? MONTHS[name.slice(0, 4).toLowerCase() === "sept" ? "sept" : name.slice(0, 3).toLowerCase()]
      : num
        ? Number(num)
        : undefined;
  const sm = mon(m[1], m[2]) ?? 1;
  const sy = Number(m[3]);
  let end: [number, number] | null = null;
  if (m[6]) end = [Number(m[6]), mon(m[4], m[5]) ?? 12];
  if (sm < 1 || sm > 12) return null;
  return { start: [sy, sm], end, index: m.index, length: m[0].length };
}

function lines(text: string): string[] {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, "")
    .split("\n")
    .map((l) => l.replace(/\t+/g, "  ").trim());
}

function headingOf(line: string): string | null {
  const t = line
    .replace(/[:：\-–—_=#*|]+$/g, "")
    .replace(/^[#*\-–—_=|\s]+/g, "")
    .trim()
    .toLowerCase();
  if (!t || t.length > 40) return null;
  return HEADING_LOOKUP.get(t) ?? null;
}

const bulletStrip = (l: string) => l.replace(/^[•▪▫◦●○■□▶►➤✓✔*·\-–—]\s+/, "").trim();

function titleCase(s: string): string {
  return s
    .toLowerCase()
    .replace(/(^|[\s.'-])([a-z])/g, (_m, a: string, b: string) => a + b.toUpperCase());
}

function looksLikeName(l: string): boolean {
  if (!l || l.length > 50 || /[@\d:/|]/.test(l)) return false;
  if (
    /\b(resume|curriculum|vitae|cv|profile|summary|objective|experience|education|skills|contact|email|phone|mobile|address|engineer|developer|manager|designer|analyst|executive|marketing|sales|intern)\b/i.test(
      l,
    )
  )
    return false;
  if (headingOf(l)) return false;
  const toks = l.split(/\s+/).filter(Boolean);
  if (toks.length < 2 || toks.length > 5) return false;
  const latin = toks.every((t) => /^[A-Za-z][A-Za-z.'-]*$/.test(t));
  const deva = toks.every((t) => /^[\u0900-\u097F.]+$/.test(t));
  return latin || deva;
}

export function ruleExtract(raw: string, opts: ExtractOptions = {}): ParsedResume {
  const now = opts.now ?? new Date();
  const all = lines(raw);
  const text = all
    .join("\n")
    .replace(/\s*[[(]\s*at\s*[\])]\s*/gi, "@")
    .replace(/\s*[[(]\s*dot\s*[\])]\s*/gi, ".");

  // ---- sections
  const sections: Record<string, string[]> = { head: [] };
  let cur = "head";
  for (const l of all) {
    const h = headingOf(l);
    if (h) {
      cur = h;
      sections[cur] ??= [];
      continue;
    }
    (sections[cur] ??= []).push(l);
  }
  const head = sections.head.filter(Boolean);

  // ---- contact
  const emails = [
    ...new Set(
      (text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g) ?? []).map(
        (e) => e.toLowerCase(),
      ),
    ),
  ];
  const phones: string[] = [];
  const phoneLines = all.filter(
    (l) => !/\b(ctc|lpa|salary|compensation|notice)\b|सीटीसी|वेतन/i.test(l) && !findRange(l),
  );
  for (const l of phoneLines) {
    for (const m of l.matchAll(/(?:\+|00)?\d[\d\s().-]{8,18}\d/g)) {
      const e = toE164(m[0]);
      if (e && !phones.includes(e)) phones.push(e);
    }
  }
  const links: { label: string; url: string }[] = [];
  const seenLinks = new Set<string>();
  for (const m of text.matchAll(
    /(?<![@\w.])(?:https?:\/\/)?(?:www\.)?((?:linkedin\.com\/(?:in|pub)\/[\w\-%.]+)|(?:github\.com\/[\w\-.]+)|(?:behance\.net\/[\w\-.]+)|(?:dribbble\.com\/[\w\-.]+)|(?:medium\.com\/@?[\w\-.]+)|(?:[\w-]+\.(?:dev|me|io|design|portfolio\.com|in|com)\/?[\w\-/.]*))/gi,
  )) {
    const host = m[1].toLowerCase();
    if (
      emails.some(
        (e) =>
          e.endsWith(host.replace(/\/.*/, "")) && text.includes(`@${host.replace(/\/.*/, "")}`),
      ) &&
      !/linkedin|github|behance|dribbble|medium/.test(host)
    )
      continue;
    if (/\.(png|jpg|pdf|docx?)$/.test(host)) continue;
    const label = host.startsWith("linkedin")
      ? "linkedin"
      : host.startsWith("github")
        ? "github"
        : host.startsWith("behance")
          ? "behance"
          : host.startsWith("dribbble")
            ? "dribbble"
            : host.startsWith("medium")
              ? "medium"
              : "portfolio";
    if (
      label === "portfolio" &&
      !/portfolio|website|site|web|link|वेबसाइट/i.test(all.find((l) => l.includes(m[1])) ?? "") &&
      !/^[\w-]+\.(dev|me|design)\b/.test(host)
    )
      continue;
    const url = `https://${host.replace(/\/+$/, "")}`;
    if (!seenLinks.has(url)) {
      seenLinks.add(url);
      links.push({ label, url });
    }
  }

  // ---- name
  let fullName: string | null = null;
  let nameConf = 0.4;
  const labelled = all
    .slice(0, 15)
    .map((l) => /^(?:full\s*)?name\s*[:\-]\s*(.+)$/i.exec(l) ?? /^नाम\s*[:\-]\s*(.+)$/.exec(l))
    .find(Boolean);
  if (labelled) {
    fullName = labelled[1].trim();
    nameConf = 0.95;
  } else {
    const stripPrefix = (l: string) =>
      l.replace(/^(?:resume|cv|curriculum vitae)\s+(?:of|for)\s+/i, "");
    const cand = head.slice(0, 8).map(stripPrefix).find(looksLikeName);
    if (cand) {
      fullName = cand;
      nameConf = 0.85;
    } else {
      const fromEmail = emails[0]
        ?.split("@")[0]
        .replace(/[\d_]+/g, " ")
        .replace(/[.\-]+/g, " ")
        .trim();
      if (fromEmail && fromEmail.split(" ").length >= 2) {
        fullName = titleCase(fromEmail);
        nameConf = 0.35;
      }
    }
  }
  if (fullName && /^[A-Z][A-Z .'-]+$/.test(fullName)) fullName = titleCase(fullName);
  if (fullName) fullName = fullName.replace(/\s+/g, " ").trim();

  // ---- headline
  const nameIdx = fullName
    ? head.findIndex((l) => l.toLowerCase().includes(fullName!.toLowerCase().split(" ")[0]))
    : -1;
  const headline =
    head
      .slice(nameIdx + 1, nameIdx + 5)
      .find(
        (l) =>
          l &&
          l.length < 90 &&
          !/[@]|\d{5}/.test(l) &&
          !headingOf(l) &&
          !/^(email|phone|mobile|location|address|linkedin|github)/i.test(l),
      ) ?? null;

  // ---- location
  let location: string | null = null;
  let locConf = 0.3;
  const locLine = all
    .slice(0, 25)
    .map((l) =>
      /^(?:current\s*)?(?:location|city|address|based in|place|स्थान|पता|शहर)\s*[:\-]\s*(.+)$/i.exec(
        l,
      ),
    )
    .find(Boolean);
  if (locLine) {
    location = locLine[1].replace(/\s*[|•].*$/, "").trim();
    locConf = 0.9;
  } else {
    for (const l of head.slice(0, 8)) {
      const c =
        CITIES.find((city) => new RegExp(`\\b${city}\\b`, "i").test(l)) ??
        Object.keys(CITY_HI).find((h) => l.includes(h));
      if (c) {
        location = CITY_HI[c] ?? c;
        locConf = 0.75;
        break;
      }
    }
  }
  if (location) {
    for (const [h, en] of Object.entries(CITY_HI)) location = location.replace(h, en);
    location =
      location
        .replace(/\b(\d{6})\b/, "")
        .replace(/[,\s]+$/, "")
        .trim() || null;
  }

  // ---- experience
  const expLines = (sections.experience ?? []).concat(
    sections.projects && !sections.experience ? [] : [],
  );
  const experience: ParsedResume["experience"] = [];
  const expSource = expLines.length ? expLines : all;
  for (let i = 0; i < expSource.length; i++) {
    const l = (expSource[i] ?? "").replace(
      new RegExp(`\\b(${MONTH_RX})[a-z]*\\s*['\u2019\`]\\s?(\\d{2})\\b`, "gi"),
      (_m, mo: string, yy: string) => `${mo} 20${yy}`,
    );
    if (!l) continue;
    const r = findRange(l);
    if (!r) continue;
    // only trust a date range in a non-experience section when the line also has a title or company word
    let rest = (l.slice(0, r.index) + " " + l.slice(r.index + r.length))
      .replace(/\b(from|since|between|during|w\.e\.f\.?)\s*$/i, "")
      .replace(
        /^\s*(?:i\s+)?(?:worked|work|working|served|was\s+employed|was\s+working)\s+as\s+(?:an?\s+)?/i,
        "",
      )
      .replace(/[.()|,\u2013\u2014-]+\s*$/g, "")
      .replace(/^[\s()|,:\-\u2013\u2014]+/, "")
      .replace(/\s+(?:from|since)\s+\.?\s*$/i, "")
      .trim();
    if (!expLines.length && !(TITLE_WORDS.test(rest) || COMPANY_WORDS.test(rest))) continue;
    if (!rest || rest.length < 3) {
      for (let k = i - 1; k >= Math.max(0, i - 2); k--) {
        const p = bulletStrip(expSource[k]);
        if (p && !findRange(p) && !/^[•▪*\-]/.test(expSource[k])) {
          rest = p;
          break;
        }
      }
    }
    if (!rest) continue;
    rest = rest.replace(/^(?:company|employer)\s*[:\-]\s*/i, "");
    const parts = rest
      .split(
        /\s+(?:at|@|with)\s+|\s*[|•]\s*|\s{2,}|\t|\s+[–—-]\s+|\s*,\s*(?=[A-Z\u0900-\u097F])|\s*\|\s*|\(|\)/i,
      )
      .map((p) => p.trim().replace(/\s{2,}/g, " "))
      .filter(Boolean);
    let title: string | null = null;
    let company: string | null = null;
    const isTitle = (p: string) =>
      TITLE_WORDS.test(p) &&
      (!COMPANY_WORDS.test(p) || TITLE_WORDS.test(p.trim().split(/\s+/).pop() ?? ""));
    for (const p of parts) {
      if (!title && isTitle(p)) title = p;
      else if (!company && (COMPANY_WORDS.test(p) || !isTitle(p))) company = p;
    }
    if (!title && parts.length >= 2) {
      title = parts[0];
      company = company && company !== parts[0] ? company : parts[1];
    }
    if (!company && parts.length === 1) company = parts[0];
    if (!company) continue;
    if (title && title === company) title = null;
    const endTuple = r.end ?? [now.getFullYear(), now.getMonth() + 1];
    const months = monthIndex(endTuple[0], endTuple[1]) - monthIndex(r.start[0], r.start[1]) + 1;
    if (months < 1 || months > 600) continue;
    experience.push({
      company: company.slice(0, 120),
      title: title ? title.slice(0, 120) : null,
      start: ym(...r.start),
      end: r.end ? ym(...r.end) : null,
      months,
      current: !r.end,
    });
  }
  // total experience: union of intervals, otherwise "N years" statements
  let totalExperienceMonths: number | null = null;
  let totalConf = 0.3;
  if (experience.length) {
    const iv = experience
      .map((e) => {
        const [sy, sm] = e.start!.split("-").map(Number);
        const [ey, em] = e.end
          ? e.end.split("-").map(Number)
          : [now.getFullYear(), now.getMonth() + 1];
        return [monthIndex(sy, sm), monthIndex(ey, em)] as [number, number];
      })
      .sort((a, b) => a[0] - b[0]);
    let sum = 0;
    let [cs, ce] = iv[0];
    for (const [s, e] of iv.slice(1)) {
      if (s <= ce + 1) ce = Math.max(ce, e);
      else {
        sum += ce - cs + 1;
        [cs, ce] = [s, e];
      }
    }
    sum += ce - cs + 1;
    totalExperienceMonths = sum;
    totalConf = 0.8;
  }
  if (totalExperienceMonths == null) {
    const y =
      /(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years?|yrs?|वर्ष|साल)(?:\s*(?:and\s*)?(\d{1,2})\s*(?:months?|महीने))?\s*(?:of\s*)?(?:total\s*|relevant\s*|work\s*|professional\s*)?(?:experience|exp|का\s*अनुभव|अनुभव)/i.exec(
        text,
      );
    if (y) {
      totalExperienceMonths = Math.round(Number(y[1]) * 12) + (y[2] ? Number(y[2]) : 0);
      totalConf = 0.7;
    } else if (/(\d{1,2})\+?\s*(?:years?|yrs?)\b(?!\s*(?:ago|old|of age))/i.test(text)) {
      totalExperienceMonths = Number(/(\d{1,2})\+?\s*(?:years?|yrs?)\b/i.exec(text)![1]) * 12;
      totalConf = 0.5;
    } else if (/\b(fresher|fresh graduate)\b|फ्रेशर/i.test(text)) {
      totalExperienceMonths = 0;
      totalConf = 0.6;
    }
  }

  // ---- education
  const education: ParsedResume["education"] = [];
  const eduLines = (sections.education ?? []).filter(Boolean);
  for (let i = 0; i < eduLines.length; i++) {
    const l = bulletStrip(eduLines[i]);
    const deg = DEGREE_RX.exec(l);
    const school = SCHOOL_WORDS.test(l);
    if (!deg && !school) continue;
    const ctx = [l, eduLines[i + 1] ?? ""].join(" | ");
    const year =
      /\b((?:19|20)\d{2})\b(?!.*\b(?:19|20)\d{2}\b.*\b(?:19|20)\d{2})/.exec(
        l.split(/[-–—]|to/).pop() ?? l,
      )?.[1] ?? /\b((?:19|20)\d{2})\b/.exec(ctx)?.[1];
    const parts = l
      .split(/\s*[|,–—]\s*|\s+-\s+|\s+(?:from|at)\s+/i)
      .map((p) => p.trim())
      .filter(Boolean);
    let institution = parts.find((p) => SCHOOL_WORDS.test(p)) ?? null;
    if (!institution && deg)
      institution =
        (eduLines[i + 1] && SCHOOL_WORDS.test(eduLines[i + 1])
          ? bulletStrip(eduLines[i + 1])
          : null) ??
        parts.find((p) => p !== deg[0] && !DEGREE_RX.test(p) && !/^\d{4}/.test(p)) ??
        null;
    if (!institution) continue;
    const degreePart = parts.find((p) => DEGREE_RX.test(p)) ?? null;
    const field =
      /\b(?:in|of|-)\s+([A-Z][A-Za-z &]+?)(?=\s*[|,(]|$)/.exec(degreePart ?? "")?.[1] ?? null;
    if (education.some((e) => e.institution === institution && e.degree === degreePart)) continue;
    education.push({
      institution: institution
        .replace(/\s*\(?\b(?:19|20)\d{2}\b.*$/, "")
        .trim()
        .slice(0, 140),
      degree: degreePart
        ? degreePart
            .replace(/\s*\(?\b(?:19|20)\d{2}\b.*$/, "")
            .trim()
            .slice(0, 100)
        : null,
      field,
      year: year ? Number(year) : null,
    });
  }

  // ---- skills
  const skillTokens: string[] = [];
  for (const l of sections.skills ?? []) {
    const body = l.replace(/^[A-Za-z &/]{3,30}:\s*/, "");
    for (const tok of bulletStrip(body).split(/[,;|•▪·]|\s{2,}|\s\/\s/)) {
      const t = tok.trim();
      if (t && t.split(/\s+/).length <= 4) skillTokens.push(t);
    }
  }
  const fromSection = normaliseSkills(
    skillTokens.filter((t) => canonicalSkill(t) != null || /^[A-Za-z0-9+#.\- ]{2,24}$/.test(t)),
  );
  const mentioned = findSkillsInText(
    [
      ...(sections.summary ?? []),
      ...(sections.experience ?? []),
      ...(sections.projects ?? []),
      ...head,
    ].join("\n"),
  );
  const skills = normaliseSkills([...fromSection, ...mentioned]);

  // ---- certifications and languages
  const certifications = (sections.certifications ?? [])
    .map(bulletStrip)
    .filter((l) => l.length > 3 && l.length < 120)
    .slice(0, 15);
  const langSource = [
    ...(sections.languages ?? []),
    ...all
      .filter((l) => /^(?:languages?|भाषा[एँं]*)\s*[:\-]/i.test(l))
      .map((l) => l.replace(/^[^:\-]+[:\-]/, "")),
  ].join(", ");
  const languages = [
    ...new Set([
      ...LANGUAGES.filter((lg) => new RegExp(`\\b${lg}\\b`, "i").test(langSource)),
      ...Object.entries(LANG_HI)
        .filter(([h]) => langSource.includes(h))
        .map(([, en]) => en),
    ]),
  ];

  // ---- notice period and CTC
  let noticePeriodDays: number | null = null;
  const np =
    /(?:notice\s*period|notice|नोटिस\s*(?:अवधि|पीरियड)?)\s*[:\-]?\s*(immediate(?:ly)?|serving|नहीं|तुरंत|\d+\s*(?:days?|weeks?|months?|दिन|सप्ताह|महीने?))/i.exec(
      text,
    ) ?? (/\b(immediate joiner|can join immediately)\b/i.test(text) ? ["", "immediate"] : null);
  if (np) {
    const v = np[1].toLowerCase();
    if (/immediate|तुरंत|serving|नहीं/.test(v)) noticePeriodDays = 0;
    else {
      const n = Number(/\d+/.exec(v)?.[0] ?? 0);
      noticePeriodDays = /month|महीन/.test(v) ? n * 30 : /week|सप्ताह/.test(v) ? n * 7 : n;
    }
  }
  const ctc = (label: string): number | null => {
    const m = new RegExp(
      `${label}\\s*(?:ctc|salary|compensation|package|सीटीसी|वेतन)?\\s*[:\\-]?\\s*(?:₹|rs\\.?|inr)?\\s*([\\d,]+(?:\\.\\d+)?)\\s*(lpa|lakhs?|lacs?|l\\b|k\\b|cr|crores?|per\\s*annum|pa\\b|लाख)?`,
      "i",
    ).exec(text);
    if (!m) return null;
    const n = Number(m[1].replace(/,/g, ""));
    const unit = (m[2] ?? "").toLowerCase();
    if (!n) return null;
    if (/lpa|lakh|lac|^l$|लाख/.test(unit)) return Math.round(n * 100000);
    if (/cr/.test(unit)) return Math.round(n * 10000000);
    if (unit === "k") return Math.round(n * 1000 * 12);
    return n >= 10000 ? n : n <= 200 ? Math.round(n * 100000) : null;
  };
  const currentCtc = ctc("(?:current|present|वर्तमान|मौजूदा)") ?? ctc("ctc\\s*\\(?current\\)?");
  const expectedCtc = ctc("(?:expected|desired|अपेक्षित)");

  const conf = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 100) / 100;
  const fieldConfidence = {
    fullName: conf(fullName ? nameConf : 0),
    email: conf(emails.length ? (emails.length === 1 ? 0.98 : 0.85) : 0),
    phone: conf(phones.length ? (phones.length === 1 ? 0.95 : 0.8) : 0),
    location: conf(location ? locConf : 0),
    links: conf(links.length ? 0.9 : 0.5),
    education: conf(education.length ? 0.75 : 0.3),
    experience: conf(experience.length ? 0.75 : 0.3),
    skills: conf(skills.length ? (fromSection.length ? 0.85 : 0.6) : 0.2),
    certifications: conf(certifications.length ? 0.8 : 0.5),
    languages: conf(languages.length ? 0.85 : 0.5),
    noticePeriod: conf(noticePeriodDays != null ? 0.9 : 0.5),
    ctc: conf(currentCtc != null || expectedCtc != null ? 0.85 : 0.5),
    totalExperience: conf(totalExperienceMonths != null ? totalConf : 0.2),
  };
  const confidence = conf(
    (fieldConfidence.fullName * 3 +
      fieldConfidence.email * 2 +
      fieldConfidence.phone * 2 +
      fieldConfidence.experience * 2 +
      fieldConfidence.skills +
      fieldConfidence.education) /
      11,
  );

  return {
    fullName,
    email: emails[0] ?? null,
    phone: phones[0] ?? null,
    emails,
    phones,
    headline: headline ? headline.slice(0, 120) : null,
    location,
    links,
    totalExperienceMonths,
    skills,
    education: education.slice(0, 8),
    experience: experience.slice(0, 20),
    certifications,
    languages,
    noticePeriodDays,
    currentCtc,
    expectedCtc,
    confidence,
    fieldConfidence,
  };
}

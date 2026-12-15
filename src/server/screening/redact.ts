/**
 * Protected-attribute stripping before scoring (plan 9.2, 7.7). Everything a model could use to infer who a person is rather than what they
 * have done is removed from the text it sees: name, contact details and links, photo mentions, gender cues (titles, pronouns, labelled
 * fields), age and birth dates, marital status, religion, caste and community, nationality, father's and spouse's names, college names
 * (configurable), education years (a proxy for age) and the postal address.
 *
 * Two layers: the ml /redact endpoint (Presidio in the container, a regex stand-in without it) and the rules below, which always run.
 * Lines are never deleted (a removed line becomes "[removed]") so line numbers stay stable for "resume line N" evidence.
 * The result is deterministic, so it is part of the cache key (REDACT_VERSION).
 */
import { createHash } from "node:crypto";
import { getIntakeMlClient } from "../ml/client";

export const REDACT_VERSION = "redact.v2";

export interface RedactOptions {
  /** full name(s) of the candidate, removed wherever they appear */
  names?: string[];
  /** college / school names known from the parsed profile, removed wherever they appear */
  institutions?: string[];
  /** default true; a workspace may keep college names when it decides they are job relevant (Settings > AI) */
  stripColleges?: boolean;
}
export interface Redacted {
  text: string;
  counts: Record<string, number>;
  engine: string;
}

const FIELD_LINE =
  /^\s*(?:gender|sex|age|dob|d\.o\.b\.?|date of birth|birth ?date|born|marital status|marital|religion|caste|sub-?caste|community|category|nationality|citizenship|mother tongue|father'?s? name|mother'?s? name|spouse'?s? name|husband'?s? name|wife'?s? name|guardian|blood group|passport(?: no\.?| number)?|aadhaar|aadhar|pan(?: no\.?| number)?|photo|photograph|address|permanent address|current address|residential address|residence|hometown|native place|place of birth|political|ethnicity|race|disability|physically challenged|handicap)\s*[:\-–]\s*.*$/i;
const FIELD_INLINE =
  /\b(?:gender|sex|marital status|religion|caste|nationality|dob|date of birth|mother tongue)\s*[:\-–]\s*[A-Za-z0-9 ./,'-]{1,40}|\bage\s*[:\-–]\s*\d{2}\b/gi;
const TITLES = /\b(?:Mr|Mrs|Ms|Miss|Mx|Shri|Smt|Kumari|Sri|Shree|Dr|MR|MRS|MS)\.?\s+(?=[A-Z])/g;
const RELATION =
  /\b(?:s\/o|d\/o|w\/o|c\/o|son of|daughter of|wife of|husband of)\b[^\n,;.]{0,50}/gi;
const GENDER_WORDS =
  /\b(?:male|female|man|woman|men|women|gentleman|lady|girl|boy|husband|wife|mother|father|mom|dad|he|she|his|her|hers|him|himself|herself)\b/gi;
const MARITAL = /\b(?:married|unmarried|divorced|widowed|widow|spouse|newly wed)\b/gi;
const RELIGION =
  /\b(?:hindu|muslim|christian|sikh|jain|buddhist|parsi|zoroastrian|jewish|islam|islamic|hinduism|christianity|sikhism|brahmin|kshatriya|vaishya|dalit|obc|sc\/st|ews|general category|scheduled caste|scheduled tribe|backward class|lingayat|maratha|rajput|kayastha|yadav|nair|iyer|iyengar|reddy)\b/gi;
const AGE =
  /\b(?:\d{2}\s*(?:years?|yrs?)\s*old|aged?\s*\d{2}|born\s+(?:in|on)\s+[A-Za-z0-9 ,/-]{3,24}|\d{1,2}[/.-]\d{1,2}[/.-](?:19|20)\d{2})\b/gi;
const BORN_YEAR =
  /\b(?:born|b\.)\s*(?:in|on|:)?\s*(?:[A-Za-z]+\s+)?(?:\d{1,2}[,\s]+)?(?:19|20)\d{2}\b/gi;
const CLASS_OF =
  /\b(?:class|batch|passing out|pass[- ]?out|graduat(?:ed|ion)(?: year| in)?|alumni batch)\s*(?:of\s*)?(?:19|20)\d{2}(?:\s*[-–]\s*(?:19|20)?\d{2})?\b/gi;
/** Work dates such as "2016 - 2019" give away age: keep the length of the job, drop the years. */
const DATE_RANGE =
  /\b((?:19|20)\d{2})\s*(?:-|–|—|to)\s*((?:19|20)\d{2}|present|current|now|till date|ongoing)\b/gi;
const HEALTH =
  /\b(?:differently[- ]abled|wheelchair|impair(?:ed|ment)|adhd|autis\w*|dyslexi\w*|deaf|hearing loss|visually|mobility issues?|chronic (?:illness|condition)|cancer|diabetes|disabilit\w*|disabled|handicap\w*|pregnan\w*|maternity|paternity|expecting a (?:baby|child)|medical leave|sick leave|mental health|depression|anxiety disorder)\b/gi;
const FAMILY =
  /\b(?:daughters?|sons?|kids?|child|children|baby|toddler|parents?(?!\s+(?:company|organi[sz]ation|class|component|node|process|directory|table|entity))|siblings?|brother|sister|grandparents?|in-laws?|single (?:mother|father|parent)|family responsibilit\w*|childcare|child care)\b/gi;
const RELIGIOUS_VENUE =
  /\b(?:temples?|mosques?|churches|church|gurudwaras?|gurdwaras?|synagogues?|monastery|pooja|puja|namaz|ramadan|ramzan|eid|bible study|sunday school|satsang|bhajan|iskcon|diwali committee|christmas committee|religious)\b/gi;
const COLLEGE_CUES =
  /\b(?:alumn(?:us|i|a|ae)|ivy league|tier[- ]?[123] (?:college|institute|university|school)|(?:[A-Z][A-Za-z.&'’-]+\s+){0,3}(?:Public School|Convent|Matriculation|Residential School|Model School|High School|Senior Secondary School)|(?:Harvard|Stanford|Yale|Princeton|Berkeley|Wharton|Kellogg|INSEAD|Cornell|Caltech|Carnegie Mellon|Oxbridge|Doon School|St\.? Stephen'?s|Presidency)\b)/gi;
const PHOTO = /\b(?:passport[- ]size(?:d)? )?(?:photo(?:graph)?|picture|headshot|selfie)\b/gi;
const PIN = /\b[1-9]\d{2}\s?\d{3}\b/g;
const STREET =
  /\b(?:flat|apt|apartment|plot|house|h\.?\s?no|door no|block|sector|phase)\s*(?:no\.?)?\s*[-#:]?\s*[A-Za-z0-9/-]+[^\n]{0,60}|\b\d{1,4}[A-Za-z]?,?\s+[A-Z][A-Za-z ]{2,30}\s+(?:road|rd|street|st|lane|nagar|colony|marg|avenue|chowk|layout|enclave|society|apartments?)\b[^\n]{0,40}/gi;
const URLS =
  /(?:https?:\/\/|www\.)\S+|\b(?:linkedin|github|gitlab|behance|dribbble|twitter|instagram|facebook|medium)\.com\/\S+|\blinkedin\.com\/in\/\S+/gi;
const HANDLE = /(?<![\w.])@[A-Za-z0-9_.]{3,}/g;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE =
  /\+\d{1,3}[\s-]?\(?\d{2,5}\)?[\s-]?\d{3,5}[\s-]?\d{3,6}|\b[6-9]\d{9}\b|\b[6-9]\d{4}[\s-]\d{5}\b|\(?\b0\d{2,4}\)?[\s-]\d{6,8}\b/g;
const INSTITUTION =
  /\b(?:[A-Z][A-Za-z.&'’-]+\s+){0,4}(?:Institute|University|College|Vidyalaya|Vidyapeeth|Polytechnic|Academy|School of [A-Z][a-z]+|Business School)(?:\s+of\s+(?:[A-Z][A-Za-z&-]+\s?){1,4})?|\b(?:IIT|NIT|IIIT|IIM|IISc|BITS|XLRI|ISB|NID|NIFT|SRCC|LSR|DU|VIT|SRM|MIT|JNU|BHU|AMU|ICAI|ICSI)(?:[ -][A-Z][a-z]+)?\b/g;
const EDU_LINE =
  /\b(?:b\.?\s?tech|b\.?\s?e\b|b\.?\s?sc|b\.?\s?com|b\.?\s?a\b|b\.?\s?b\.?\s?a|bca|mca|m\.?\s?tech|m\.?\s?sc|m\.?\s?com|m\.?\s?a\b|mba|pgdm|ph\.?d|bachelor|master|diploma|graduat|post[- ]graduat|10th|12th|ssc|hsc|cbse|icse|higher secondary|secondary school|education)\b/i;
const YEAR = /\b(?:19|20)\d{2}\b/g;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function bump(c: Record<string, number>, k: string, n = 1) {
  if (n) c[k] = (c[k] ?? 0) + n;
}
function sub(
  text: string,
  rx: RegExp,
  to: string | ((m: string) => string),
  c: Record<string, number>,
  key: string,
) {
  return text.replace(rx, (m: string) => {
    const r = typeof to === "string" ? to : to(m);
    if (r !== m) bump(c, key);
    return r;
  });
}

function nameRegexes(names: string[]): RegExp[] {
  const out: RegExp[] = [];
  const seen = new Set<string>();
  for (const n of names) {
    const full = n.trim().replace(/\s+/g, " ");
    if (full.length < 3) continue;
    const parts = full.split(" ").filter((p) => p.length >= 3);
    for (const v of [full, ...parts]) {
      const k = v.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(new RegExp(`(?<![\\p{L}])${esc(v)}(?![\\p{L}])`, "giu"));
    }
  }
  return out;
}

/** Rules only (no network). Exported for tests and the blind-mode view. */
export function redactRules(input: string, opts: RedactOptions = {}): Redacted {
  const counts: Record<string, number> = {};
  const stripColleges = opts.stripColleges !== false;
  const nameRx = nameRegexes(opts.names ?? []);
  const instRx = (opts.institutions ?? [])
    .filter((s) => s.trim().length >= 3)
    .map((s) => new RegExp(esc(s.trim()), "gi"));
  const lines = input.replace(/\r/g, "").split("\n");
  const out = lines.map((line0) => {
    let line = line0;
    if (!line.trim()) return line;
    if (FIELD_LINE.test(line)) {
      bump(counts, "personal_field_lines");
      return "[removed]";
    }
    const edu = EDU_LINE.test(line);
    line = sub(line, EMAIL, "[email]", counts, "email");
    line = sub(line, URLS, "[link]", counts, "link");
    line = sub(line, HANDLE, "[handle]", counts, "link");
    line = sub(line, FIELD_INLINE, "[removed]", counts, "personal_field_lines");
    line = sub(line, PHONE, () => "[phone]", counts, "phone");
    line = sub(line, STREET, "[address]", counts, "address");
    line = sub(line, PIN, "[address]", counts, "address");
    line = sub(line, AGE, "[removed]", counts, "age");
    line = sub(line, BORN_YEAR, "[removed]", counts, "age");
    line = sub(line, CLASS_OF, "[removed]", counts, "age");
    line = sub(
      line,
      DATE_RANGE,
      (m) => {
        const mm = /^((?:19|20)\d{2})\s*(?:-|–|—|to)\s*((?:19|20)\d{2})$/i.exec(m);
        if (!mm) return m.replace(/(?:19|20)\d{2}/, "[year]");
        const yrs = Math.abs(Number(mm[2]) - Number(mm[1]));
        return `[year] - [year] (${yrs} ${yrs === 1 ? "year" : "years"})`;
      },
      counts,
      "date_range",
    );
    line = sub(line, HEALTH, "[removed]", counts, "health");
    line = sub(line, FAMILY, "[removed]", counts, "family");
    line = sub(line, RELIGIOUS_VENUE, "[removed]", counts, "religion_caste");
    line = sub(line, RELATION, "[removed]", counts, "family");
    line = sub(line, TITLES, "", counts, "gender");
    for (const rx of nameRx) line = sub(line, rx, "[candidate]", counts, "name");
    line = sub(line, PHOTO, "[removed]", counts, "photo");
    line = sub(line, MARITAL, "[removed]", counts, "marital_status");
    line = sub(line, RELIGION, "[removed]", counts, "religion_caste");
    if (stripColleges) {
      for (const rx of instRx) line = sub(line, rx, "[college]", counts, "college");
      line = sub(line, INSTITUTION, "[college]", counts, "college");
      line = sub(line, COLLEGE_CUES, "[college]", counts, "college");
    }
    if (edu) line = sub(line, YEAR, "[year]", counts, "education_year");
    line = sub(
      line,
      GENDER_WORDS,
      (m) => {
        const l = m.toLowerCase();
        const cap = (w: string) =>
          m[0] === m[0].toUpperCase() && m[0] !== m[0].toLowerCase()
            ? w[0].toUpperCase() + w.slice(1)
            : w;
        if (l === "he" || l === "she") return cap("they");
        if (l === "his" || l === "her" || l === "hers") return cap("their");
        if (l === "him") return cap("them");
        if (l === "himself" || l === "herself") return cap("themselves");
        return "[removed]";
      },
      counts,
      "gender",
    );
    return line;
  });
  return { text: out.join("\n"), counts, engine: "rules" };
}

/** Rules plus the ml /redact endpoint (Presidio when the container is up). A failing endpoint never blocks scoring: the rules already ran. */
export async function redactForScoring(text: string, opts: RedactOptions = {}): Promise<Redacted> {
  let work = text;
  let engine = "rules";
  const extra: Record<string, number> = {};
  try {
    const ml = await getIntakeMlClient();
    if (ml) {
      // the endpoint replaces whole text, so send line by line groups to keep the line count
      const r = await ml.redact({ text: work });
      // the built-in stand-in ("regex") is weaker than the rules below and can eat dates, so only a real engine's output is used
      if (
        r.engine &&
        r.engine !== "regex" &&
        r.text.split("\n").length === work.split("\n").length
      ) {
        work = r.text;
        engine = r.engine ? `${r.engine}+rules` : "ml+rules";
        for (const e of r.entities)
          extra[`ml_${e.kind.toLowerCase()}`] = (extra[`ml_${e.kind.toLowerCase()}`] ?? 0) + 1;
      }
    }
  } catch {
    /* fall back to the rules alone */
  }
  const res = redactRules(work, opts);
  return {
    text: res.text,
    counts: { ...extra, ...res.counts },
    engine: engine === "rules" ? "rules" : engine,
  };
}

/** Prefix every line with its number: [1] text. The model quotes the text; the server finds the line again. */
export function numberLines(text: string): string {
  return text
    .split("\n")
    .map((l, i) => `[${i + 1}] ${l}`)
    .join("\n");
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

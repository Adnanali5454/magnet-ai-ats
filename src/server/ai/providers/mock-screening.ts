/**
 * Mock scorer and rubric drafter. Deterministic text rules, no network. They behave like a cautious model so the whole screening flow can
 * be demoed and tested offline: evidence is quoted from the text, a skills-list mention counts for less than a described result, and no
 * evidence means "unknown" (score 0, low confidence, listed under toVerify), never a guess. The mock only sees redacted text.
 */
import type { MatchScore, RubricDraft, ScoreMatchInput } from "../prompts";

const STOP = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "have",
  "has",
  "from",
  "into",
  "are",
  "was",
  "will",
  "years",
  "year",
  "experience",
  "work",
  "working",
  "knowledge",
  "skills",
  "skill",
  "strong",
  "good",
  "ability",
  "able",
  "hands",
  "using",
  "use",
  "such",
  "etc",
  "plus",
  "must",
  "nice",
  "least",
  "more",
  "than",
  "any",
  "all",
  "our",
  "your",
  "you",
  "can",
  "who",
  "role",
  "team",
  "teams",
]);
const SYN: Record<string, string[]> = {
  ts: ["typescript"],
  typescript: ["ts"],
  js: ["javascript"],
  javascript: ["js", "node"],
  postgres: ["postgresql", "psql"],
  postgresql: ["postgres"],
  sql: ["postgres", "mysql", "queries"],
  k8s: ["kubernetes"],
  kubernetes: ["k8s"],
  leadership: ["led", "managed", "mentored", "lead"],
  sales: ["selling", "quota", "revenue", "closed"],
  design: ["designed", "figma", "ux", "ui"],
  seo: ["search"],
  events: ["event"],
};
const STRENGTH =
  /\b(led|built|owned|designed|launched|managed|shipped|delivered|architected|scaled|grew|increased|reduced|improved|negotiated|closed|ran|organised|organized|created|drove|founded)\b|\d+\s?%|[₹$]\s?\d|\b\d+\+?\s(clients|users|events|people|customers|stakeholders|members|engineers|deals|campaigns|releases|vendors|attendees)\b/i;

const tok = (t: string): string[] => t.toLowerCase().match(/[a-z0-9+#.]+/g) ?? [];
const stem = (w: string) =>
  w.length > 4 ? w.replace(/(ing|ed|es|s)$/, "") : w.length > 3 ? w.replace(/s$/, "") : w;

function termsOf(c: { label: string; description?: string; keywords?: string[] }): {
  terms: string[][];
  anyOf: boolean;
} {
  if (c.keywords?.length)
    return { terms: c.keywords.map((k) => tok(k).map(stem)).filter((t) => t.length), anyOf: true };
  const words = [...new Set(tok(`${c.label} ${c.description ?? ""}`))]
    .filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w))
    .map(stem);
  return { terms: words.map((w) => [w]), anyOf: false };
}

function lineHas(lineStems: Set<string>, term: string[]): boolean {
  return term.every((w) => lineStems.has(w) || (SYN[w] ?? []).some((s) => lineStems.has(stem(s))));
}

const isListLine = (l: string) =>
  /^(\d+\s*[:.)]\s*)?(technical\s+)?(core\s+)?(skills?|tools|technologies|stack|keywords|expertise)\b/i.test(
    l.replace(/^\[\d+\]\s*/, ""),
  ) ||
  (l.match(/,/g) ?? []).length >= 5 ||
  // keyword soup: a long run of words with no sentence and no result in it
  (tok(l).length >= 9 && !/[.!?]/.test(l.replace(/^\[\d+\]\s*/, "")) && !STRENGTH.test(l));

const LINE_NO = /^\[(\d+)\]\s?/;

function yearsNear(lines: string[]): number {
  let best = 0;
  for (const l of lines)
    for (const m of l.matchAll(/(\d+(?:\.\d+)?)\s*\+?\s*(?:years?|yrs?)/gi))
      best = Math.max(best, Number(m[1]));
  return best;
}

const MONTHS: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};
function ranges(text: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  const re =
    /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{4})\s*(?:-|–|to)\s*(present|current|now|(?:(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{4})))/gi;
  for (const m of text.matchAll(re)) {
    const s = Number(m[2]) * 12 + MONTHS[m[1].toLowerCase()];
    const e = m[4] ? Number(m[5]) * 12 + MONTHS[m[4].toLowerCase()] : 2026 * 12 + 9;
    if (e >= s) out.push({ start: s, end: e });
  }
  return out.sort((a, b) => a.start - b.start);
}

function risksOf(text: string): string[] {
  const out: string[] = [];
  const rs = ranges(text);
  const short = rs.filter((r) => r.end - r.start < 12);
  if (rs.length >= 3 && short.length >= 3)
    out.push(
      `${short.length} of ${rs.length} listed roles lasted under 12 months: worth asking about the reasons for each move.`,
    );
  for (let i = 1; i < rs.length; i++) {
    const gap = rs[i].start - rs[i - 1].end;
    if (gap > 6) {
      out.push(
        `There is a gap of about ${gap} months between two roles on the resume: ask what the time covered.`,
      );
      break;
    }
  }
  return out;
}

export function mockScoreMatch(i: ScoreMatchInput & { resumeText: string }): MatchScore {
  const redFlags = i.redFlags ?? [];
  const numbered = i.resumeText
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const all = [
    ...numbered,
    ...(i.answersText ?? "")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean),
  ];
  const items = all.map((raw) => {
    const text = raw.replace(LINE_NO, "");
    return {
      raw,
      text,
      stems: new Set(tok(text).map(stem)),
      list: isListLine(raw),
      words: tok(text).length,
    };
  });
  // a short line right after a skills list is the wrapped end of that list; a very short line is a heading, not described work
  items.forEach((it, i) => {
    if (!it.list && i > 0 && items[i - 1].list && it.words < 5) it.list = true;
    if (!it.list && it.words < 4) it.list = true;
  });
  const criteria = i.criteria.map((c) => {
    const { terms, anyOf } = termsOf(c);
    const need = anyOf ? 1 : Math.max(1, Math.min(terms.length, 3));
    const hits = items
      .map((it) => {
        const matched = terms.filter((t) => lineHas(it.stems, t)).length;
        return { it, matched };
      })
      // a name in a skills list is not evidence (it is the easiest thing to stuff): only described work counts
      .filter((h) => h.matched > 0 && !h.it.list);
    // distinct terms found anywhere
    const found = new Set<number>();
    for (const h of hits) terms.forEach((t, ti) => lineHas(h.it.stems, t) && found.add(ti));
    const described = hits.filter((h) => !h.it.list);
    const strong = described.filter((h) => STRENGTH.test(h.it.text));
    const cov = anyOf ? (found.size > 0 ? 1 : 0) : Math.min(1, found.size / need);
    const breadth = Math.min(1, (described.length + 0.4 * (hits.length - described.length)) / 3);
    const strength = Math.min(1, strong.length / 2);
    let years = 0;
    const reqYears = /(\d+(?:\.\d+)?)\s*\+?\s*(?:years?|yrs?)/i.exec(
      `${c.label} ${c.description ?? ""}`,
    );
    if (reqYears) years = yearsNear(hits.map((h) => h.it.text));
    let base = 0.45 * cov + 0.25 * breadth + 0.3 * strength;
    if (reqYears) base = base * 0.6 + 0.4 * Math.min(1, years / Number(reqYears[1]));
    if (hits.length && described.length === 0) base = Math.min(base, 0.45); // only named in a skills list
    const score = hits.length ? Math.round(Math.min(1, base) * 5 * 2) / 2 : 0;
    const evidence = hits
      .sort(
        (a, b) =>
          Number(STRENGTH.test(b.it.text)) - Number(STRENGTH.test(a.it.text)) ||
          b.matched - a.matched,
      )
      .slice(0, 2)
      .map((h) => ({ quote: h.it.text.slice(0, 160), source: "resume" }));
    const confidence = !hits.length
      ? 0.2
      : Math.min(0.95, 0.35 + 0.2 * described.length + 0.15 * strong.length);
    return {
      key: c.key,
      score,
      confidence: Math.round(confidence * 100) / 100,
      evidence,
      gap: hits.length
        ? score < 3
          ? "Only light evidence of this in the text."
          : null
        : "No evidence of this in the text.",
    };
  });
  const flagHits = redFlags
    .map((r) => {
      const words = tok(r.label)
        .filter((w) => w.length > 3 && !STOP.has(w))
        .map(stem);
      const hit = items.find((it) => words.length && words.every((w) => it.stems.has(w)));
      return hit ? { key: r.key, quote: hit.text.slice(0, 160) } : null;
    })
    .filter((x): x is { key: string; quote: string } => !!x);
  const labelOf = (k: string) => i.criteria.find((c) => c.key === k)?.label ?? k;
  const known = criteria.filter((c) => c.evidence.length);
  const top = [...known].sort((a, b) => b.score - a.score).slice(0, 2);
  const toVerify = criteria.filter((c) => !c.evidence.length).map((c) => c.key);
  const weak = known.filter((c) => c.score < 3);
  const summary = [
    top.length
      ? `Strongest on ${top.map((c) => `${labelOf(c.key)} (${c.score}/5)`).join(" and ")}.`
      : "No clear evidence yet for any criterion.",
    weak.length
      ? `Lighter evidence for ${weak
          .slice(0, 2)
          .map((c) => labelOf(c.key))
          .join(" and ")}.`
      : "No criterion with thin evidence.",
    toVerify.length
      ? `${toVerify.length} criteria to verify: ${toVerify.slice(0, 3).map(labelOf).join(", ")}.`
      : "Every criterion has evidence in the text.",
  ].join("\n");
  const questions = [...criteria]
    .filter((c) => !c.evidence.length || c.score < 3)
    .slice(0, 4)
    .map((c) => `Can you walk me through your hands-on experience with ${labelOf(c.key)}?`);
  return {
    criteria,
    redFlags: flagHits,
    summary,
    risks: risksOf(i.resumeText),
    questions,
    toVerify,
  };
}

// ---- rubric drafting from plain words ---------------------------------------------------------------------------------------------

const CITY_RX =
  /\b(?:based in|located in|work(?:ing)? from|office in|onsite in|on-site in|in office at)\s+([A-Za-z ,/&]+?)(?:[.;\n]|$| and (?:must|should|need))/i;

export function mockRubricDraft(i: {
  jobTitle: string;
  text: string;
  existing: string[];
}): RubricDraft {
  const raw = i.text.replace(/\r/g, "");
  const parts = raw
    .split(/\n|(?<=[.;!?])\s+|\s+-\s+|•/)
    .map((s) => s.trim().replace(/^[-*\d.)\s]+/, ""))
    .filter((s) => s.length > 2);
  const knockouts: RubricDraft["knockouts"] = [];
  const criteria: RubricDraft["criteria"] = [];
  const redFlags: RubricDraft["redFlags"] = [];
  const open: string[] = [];
  const mk = (
    type: RubricDraft["knockouts"][number]["type"],
    label: string,
    extra: Partial<RubricDraft["knockouts"][number]> = {},
  ) =>
    knockouts.push({
      type,
      label,
      cities: [],
      remoteOk: null,
      maxDays: null,
      minYears: null,
      skill: null,
      ...extra,
    });
  for (const s of parts) {
    const low = s.toLowerCase();
    if (
      /\b(age|aged|young|gender|male|female|married|unmarried|religion|caste|nationality|photo|looks)\b/.test(
        low,
      ) &&
      !/\bmanage/.test(low)
    ) {
      open.push(
        `Left out "${s.slice(0, 60)}": a rubric cannot use age, gender, marital status, religion, caste, nationality or appearance.`,
      );
      continue;
    }
    const notice =
      /notice(?: period)?[^.\d]{0,30}(?:under|below|within|max(?:imum)?|less than|up to|at most|of)?\s*(\d+)\s*(days?|weeks?|months?)/i.exec(
        s,
      ) ?? /(?:join|joining)[^.\d]{0,25}within\s*(\d+)\s*(days?|weeks?|months?)/i.exec(s);
    if (notice) {
      const n =
        Number(notice[1]) * (/week/i.test(notice[2]) ? 7 : /month/i.test(notice[2]) ? 30 : 1);
      mk("notice_period", `Can join within ${n} days`, { maxDays: n });
      continue;
    }
    if (
      /\b(work authori[sz]ation|right to work|work permit|visa|legally (?:allowed|authori[sz]ed) to work)\b/i.test(
        s,
      )
    ) {
      mk("work_authorisation", "Has the right to work in the job's country");
      continue;
    }
    const minExp =
      /(?:at least|minimum(?: of)?|min\.?|over|\b)\s*(\d+(?:\.\d+)?)\s*\+?\s*(?:years?|yrs?)\b/i.exec(
        s,
      );
    const must = /\b(must|need|needs|required|requirement|mandatory|essential|only)\b/i.test(s);
    if (
      minExp &&
      must &&
      /\b(at least|minimum|min|over)\b|\+/i.test(s) &&
      !/\bskill\b/i.test(low) &&
      !criteriaLike(s)
    ) {
      mk("min_experience", `At least ${minExp[1]} years of experience`, {
        minYears: Number(minExp[1]),
      });
      continue;
    }
    const city = CITY_RX.exec(s);
    if (city && (must || /\bbased\b/i.test(s))) {
      const cities = city[1]
        .split(/,|\/|\band\b|\bor\b/i)
        .map((c) => c.trim())
        .filter((c) => c && c.length < 30);
      mk("location", `Based in ${cities.join(" or ")}`, {
        cities,
        remoteOk: /\bremote\b/i.test(s),
      });
      continue;
    }
    if (
      /\bremote\b/i.test(s) &&
      must &&
      !criteria.length &&
      !knockouts.some((k) => k.type === "location")
    ) {
      continue;
    }
    if (/\b(red flag|avoid|concern|worry|warning sign|job.?hopp|unexplained gap)\b/i.test(s)) {
      redFlags.push({
        label: s.replace(/^(red flags?|avoid|concerns?)[:\s-]*/i, "").slice(0, 120),
        description: "",
      });
      continue;
    }
    const mustSkill =
      /\b(?:must|need|needs|required)\s+(?:have|know|be able to)?\s*([A-Za-z0-9+#./ ]{2,40}?)(?:\s+(?:experience|skills?|knowledge))?\s*$/i.exec(
        s,
      );
    if (
      mustSkill &&
      /\b(skill|must have|required|mandatory)\b/i.test(low) &&
      mustSkill[1].split(" ").length <= 3 &&
      /^[A-Za-z0-9+#./ ]+$/.test(mustSkill[1])
    ) {
      mk("skill", `Has ${mustSkill[1].trim()}`, { skill: mustSkill[1].trim() });
    }
    const nice = /\b(nice to have|bonus|plus|good to have|preferred|would help|advantage)\b/i.test(
      s,
    );
    const label = s
      .replace(
        /\b(nice to have|good to have|bonus|a plus|plus|must have|must|should|need to|needs to|we need|looking for|required|preferred|experience (?:in|with|of))\b[:,]?/gi,
        " ",
      )
      .replace(/\s+/g, " ")
      .trim()
      .replace(
        /\b(?:is|are)\s+(?:a|an|the)?\s*(?:bonus|plus|important|key|critical|core)?\s*[.,;:]*$/i,
        "",
      )
      .replace(/^(?:strong|good|solid)\s+/i, "")
      .replace(/\s+(?:knowledge|experience)\s+is\s*$/i, "")
      .replace(/^[,;:.\s]+|[,;:.\s]+$/g, "");
    if (label.length < 3) continue;
    const important = /\b(important|key|critical|core|most|mainly|primarily|heavily)\b/i.test(s);
    const weight = nice ? 2 : important ? 9 : must ? 7 : 5;
    const words = [...new Set(tok(label).filter((w) => w.length > 2 && !STOP.has(w)))];
    criteria.push({
      label: label.charAt(0).toUpperCase() + label.slice(1, 90),
      description: "",
      weight,
      tier: nice ? "nice" : "core",
      keywords: words.slice(0, 6),
    });
  }
  if (!criteria.length) {
    criteria.push({
      label: i.jobTitle,
      description: "Relevant experience for the role",
      weight: 5,
      tier: "core",
      keywords: tok(i.jobTitle)
        .filter((w) => w.length > 2)
        .slice(0, 4),
    });
    open.push(
      "The text did not name skills or results to look for. Add what good looks like for this role.",
    );
  }
  if (!knockouts.length)
    open.push(
      "No must-have rules found (location, notice period, work authorisation, minimum experience). Add them if any apply.",
    );
  return {
    criteria: criteria.slice(0, 12),
    knockouts,
    redFlags,
    evidenceRules:
      "Count a skill only when the resume describes work done with it. A name in a skills list is weak evidence.",
    openQuestions: open,
  };
}
function criteriaLike(s: string) {
  return /\b(experience (?:in|with)|working with|using)\b/i.test(s);
}

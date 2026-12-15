/**
 * Text that goes into embeddings and keyword queries. Names, e-mails and phones are never embedded: a person is found by what they did,
 * not by who they are (plan 9.2: no name origin, no protected attributes). Skills are normalised so "reactjs" and "React" match.
 */
import { createHash } from "node:crypto";

const SYNONYMS: Record<string, string> = {
  js: "javascript",
  ts: "typescript",
  reactjs: "react",
  "react.js": "react",
  nodejs: "node",
  "node.js": "node",
  k8s: "kubernetes",
  postgresql: "postgres",
  psql: "postgres",
  ml: "machine learning",
  ui: "user interface",
  ux: "user experience",
  hr: "human resources",
  seo: "seo",
  gcp: "google cloud",
};
const STOP = new Set(
  "a an and are as at be but by for from in is it of on or that the to with who what which me my we you find show list people person candidate candidates someone anyone".split(
    " ",
  ),
);

export const tokensOf = (t: string): string[] =>
  (t.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+#.]*/gu) ?? []).map((x) =>
    x.replace(/[.]+$/, ""),
  );

/** Lower case, synonyms expanded, used for embeddings (documents and queries alike). */
export function normalizeForEmbedding(text: string): string {
  return tokensOf(text)
    .map((t) => SYNONYMS[t] ?? t)
    .join(" ");
}

export const normalizeSkill = (s: string) => {
  const t = s.trim().toLowerCase();
  return SYNONYMS[t] ?? t;
};

/** Words for the keyword side. OR semantics: more matching words rank higher (ts_rank_cd), no word is mandatory. */
export function keywordTokens(q: string): string[] {
  const out = new Set<string>();
  for (const t of tokensOf(q)) {
    const n = (SYNONYMS[t] ?? t).split(/\s+/);
    for (const w of n) {
      const clean = w.replace(/[^\p{L}\p{N}]/gu, "");
      if (clean.length >= 2 && !STOP.has(clean)) out.add(clean);
    }
  }
  return [...out].slice(0, 16);
}
export const tsQueryOf = (q: string): string | null => {
  const t = keywordTokens(q);
  return t.length ? t.join(" | ") : null;
};

export interface EmbedCandidateInput {
  headline?: string | null;
  currentTitle?: string | null;
  currentCompany?: string | null;
  city?: string | null;
  skills?: unknown;
  totalExperienceMonths?: number | null;
  noticePeriodDays?: number | null;
}
interface ProfileData {
  headline?: string | null;
  skills?: string[];
  experience?: { company?: string; title?: string | null; months?: number | null }[];
  education?: { institution?: string; degree?: string | null; field?: string | null }[];
  certifications?: string[];
}

export function candidateEmbeddingText(c: EmbedCandidateInput, profile?: unknown): string {
  const p = (profile && typeof profile === "object" ? profile : {}) as ProfileData;
  const skills = [...new Set([...((c.skills as string[]) ?? []), ...(p.skills ?? [])])];
  const years =
    c.totalExperienceMonths != null ? `${Math.round(c.totalExperienceMonths / 12)} years` : "";
  const parts = [
    c.currentTitle && `Current role: ${c.currentTitle}`,
    c.currentCompany && `at ${c.currentCompany}`,
    c.headline ?? p.headline,
    years && `Experience: ${years}`,
    c.city && `Location: ${c.city}`,
    skills.length && `Skills: ${skills.join(", ")}`,
    ...(p.experience ?? [])
      .slice(0, 8)
      .map((e) => [e.title, e.company && `at ${e.company}`].filter(Boolean).join(" ")),
    ...(p.education ?? []).slice(0, 3).map((e) => [e.degree, e.field].filter(Boolean).join(" ")),
    (p.certifications ?? []).slice(0, 5).join(", "),
  ].filter(Boolean);
  return normalizeForEmbedding(parts.join(". ")).slice(0, 6000);
}

export interface EmbedJobInput {
  title: string;
  team?: string | null;
  skillsMust?: unknown;
  skillsNice?: unknown;
  description?: string | null;
  locations?: unknown;
}
export function jobEmbeddingText(j: EmbedJobInput): string {
  const must = (j.skillsMust as string[]) ?? [];
  const nice = (j.skillsNice as string[]) ?? [];
  return normalizeForEmbedding(
    [
      `Role: ${j.title}`,
      j.team && `Team: ${j.team}`,
      must.length && `Skills: ${must.join(", ")}`,
      nice.length && `Also useful: ${nice.join(", ")}`,
      (j.description ?? "").slice(0, 2500),
    ]
      .filter(Boolean)
      .join(". "),
  ).slice(0, 6000);
}

export const hashText = (model: string, text: string) =>
  createHash("sha256").update(`${model}\n${text}`).digest("hex");

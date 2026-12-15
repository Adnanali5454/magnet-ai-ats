import type { ParsedResume } from "../../src/server/ai/prompts";

export interface Expected {
  fullName: string;
  email: string;
  phone: string;
  experience: { company: string; title: string; start: string; end: string | null }[];
}
const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/\s+/g, " ").trim();

export function scoreOne(got: ParsedResume, exp: Expected) {
  const name = norm(got.fullName) === norm(exp.fullName);
  const email = norm(got.email) === norm(exp.email);
  const phone = got.phone === exp.phone;
  let entries = 0;
  let exact = 0;
  const wrong: string[] = [];
  for (const e of exp.experience) {
    const m = got.experience.find(
      (g) =>
        norm(g.company) === norm(e.company) &&
        norm(g.title) === norm(e.title) &&
        (g.start ?? "").slice(0, 4) === e.start.slice(0, 4) &&
        (g.end ?? "").slice(0, 4) === (e.end ?? "").slice(0, 4),
    );
    if (m) {
      entries++;
      if (m.start === e.start && m.end === e.end) exact++;
    } else wrong.push(`${e.title} @ ${e.company}`);
  }
  return {
    name,
    email,
    phone,
    all3: name && email && phone,
    entries,
    exact,
    total: exp.experience.length,
    wrong,
  };
}
export function summarise(rows: ReturnType<typeof scoreOne>[]) {
  const n = rows.length;
  const rate = (f: (r: (typeof rows)[number]) => boolean) => rows.filter(f).length / n;
  const tot = rows.reduce((s, r) => s + r.total, 0);
  return {
    resumes: n,
    name: rate((r) => r.name),
    email: rate((r) => r.email),
    phone: rate((r) => r.phone),
    nameEmailPhone: rate((r) => r.all3),
    experienceEntries: tot ? rows.reduce((s, r) => s + r.entries, 0) / tot : 1,
    experienceMonthExact: tot ? rows.reduce((s, r) => s + r.exact, 0) / tot : 1,
    experienceEntryCount: tot,
  };
}

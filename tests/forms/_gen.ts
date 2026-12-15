/** Seeded random form generator for property-style tests: valid definitions with forward jumps, show rules, scoring and calculator steps. */
import {
  FormDefinitionSchema,
  type Answers,
  type Condition,
  type FormDefinition,
  type Question,
} from "../../src/lib/forms/types";

export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)],
    chance: (p: number) => next() < p,
  };
}

const TYPES = [
  "short_text",
  "number",
  "multiple_choice",
  "yes_no",
  "opinion_scale",
  "rating",
  "dropdown",
  "nps",
] as const;

export function genDef(seed: number): FormDefinition {
  const r = rng(seed);
  const n = r.int(3, 14);
  const qs: Question[] = [];
  const cond = (before: Question[]): Condition | undefined => {
    if (!before.length || !r.chance(0.5)) return undefined;
    const q = r.pick(before);
    if (
      q.type === "number" ||
      q.type === "nps" ||
      q.type === "rating" ||
      q.type === "opinion_scale"
    )
      return {
        ref: q.id,
        op: r.pick(["gt", "gte", "lt", "lte", "equals"] as const),
        value: r.int(0, 6),
      };
    if (q.type === "yes_no") return { ref: q.id, op: "equals", value: r.pick(["yes", "no"]) };
    if (q.options?.length)
      return {
        ref: q.id,
        op: r.pick(["equals", "not_equals", "in"] as const),
        value: r.chance(0.5) ? q.options[0].id : [q.options[0].id, q.options[1].id],
      };
    return r.chance(0.5) ? { ref: q.id, op: "not_empty" } : { ref: q.id, op: "is_empty" };
  };
  for (let i = 0; i < n; i++) {
    const type = r.pick(TYPES);
    const q: Question = {
      id: `q${i + 1}`,
      type,
      title: `Question ${i + 1} for {{name|you}}`,
      required: r.chance(0.4),
      jumps: [],
    } as Question;
    if (type === "multiple_choice" || type === "dropdown")
      q.options = [0, 1, 2].map((k) => ({
        id: `o${k + 1}`,
        label: `Option ${k + 1}`,
        score: r.int(0, 5),
      }));
    if (type === "number") {
      q.weight = r.int(0, 2);
      q.min = 0;
      q.max = 9;
    }
    if (type === "rating" || type === "opinion_scale") q.steps = 5;
    if (r.chance(0.3)) q.showIf = cond(qs);
    qs.push(q);
  }
  qs.forEach((q, i) => {
    if (i < n - 1 && r.chance(0.35)) {
      const c = cond(qs.slice(0, i + 1)) ?? { ref: q.id, op: "not_empty" as const };
      const to = r.chance(0.2) ? "end:fast" : qs[r.int(i + 1, n - 1)].id;
      q.jumps = [{ when: c, to }];
    }
  });
  return FormDefinitionSchema.parse({
    title: "Generated",
    questions: qs,
    endings: [
      { id: "high", title: "High", message: "", when: { ref: "score", op: "gte", value: 8 } },
      { id: "fast", title: "Fast", message: "" },
      { id: "thanks", title: "Thanks", message: "" },
    ].map((e, k) => (k === 1 ? { ...e, when: { ref: "score", op: "lt", value: 0 } } : e)),
    variables: [{ id: "bonus", name: "Bonus", initial: 1 }],
    calc: [{ after: "q1", variable: "bonus", op: "add", value: 2 }],
  });
}

export function genAnswers(def: FormDefinition, seed: number, fill = 0.8): Answers {
  const r = rng(seed ^ 0x9e3779b9);
  const a: Answers = {};
  for (const q of def.questions) {
    if (!r.chance(fill)) continue;
    switch (q.type) {
      case "short_text":
        a[q.id] = r.chance(0.5) ? "hello" : "x".repeat(r.int(1, 30));
        break;
      case "number":
        a[q.id] = r.int(0, 9);
        break;
      case "multiple_choice":
      case "dropdown":
        a[q.id] = r.pick(q.options!).id;
        break;
      case "yes_no":
        a[q.id] = r.chance(0.5);
        break;
      case "rating":
      case "opinion_scale":
        a[q.id] = r.int(1, 5);
        break;
      case "nps":
        a[q.id] = r.int(0, 10);
        break;
    }
  }
  return a;
}

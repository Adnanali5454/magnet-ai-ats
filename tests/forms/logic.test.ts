import { describe, expect, it } from "vitest";
import { genAnswers, genDef, rng } from "./_gen";
import {
  evalCondition,
  emptyCtx,
  normaliseAnswer,
  recall,
  sanitiseAnswers,
  validateDefinition,
  hasErrors,
  walk,
  failsKnockout,
  nextStep,
  cleanText,
} from "../../src/lib/forms/logic";
import { FormDefinitionSchema, type Answers, type Question } from "../../src/lib/forms/types";

const SEEDS = Array.from({ length: 250 }, (_, i) => i + 1);

describe("logic engine: property style over random forms", () => {
  it("generated definitions are valid", () => {
    for (const s of SEEDS) {
      const d = genDef(s);
      expect(hasErrors(validateDefinition(d)), `seed ${s}`).toBe(false);
    }
  });

  it("a walk always ends, is deterministic and only moves forward", () => {
    for (const s of SEEDS) {
      const d = genDef(s);
      const a = genAnswers(d, s);
      const w1 = walk(d, a);
      const w2 = walk(d, JSON.parse(JSON.stringify(a)));
      expect(w1.path, `seed ${s}`).toEqual(w2.path);
      expect(w1.score).toBe(w2.score);
      expect(w1.ending?.id).toBe(w2.ending?.id);
      const idx = w1.path.map((id) => d.questions.findIndex((q) => q.id === id));
      for (let i = 1; i < idx.length; i++) expect(idx[i]).toBeGreaterThan(idx[i - 1]);
      if (w1.complete) expect(w1.ending).not.toBeNull();
      else expect(w1.stoppedAt).not.toBeNull();
    }
  });

  it("answer key order does not change the outcome", () => {
    for (const s of SEEDS.slice(0, 80)) {
      const d = genDef(s);
      const a = genAnswers(d, s);
      const rev: Answers = Object.fromEntries(Object.entries(a).reverse());
      const x = walk(d, a);
      const y = walk(d, rev);
      expect(y.path).toEqual(x.path);
      expect(y.score).toBe(x.score);
      expect(y.ctx.vars).toEqual(x.ctx.vars);
    }
  });

  it("answers to questions that logic hid are dropped, never scored", () => {
    for (const s of SEEDS) {
      const d = genDef(s);
      const a = genAnswers(d, s, 1);
      const san = sanitiseAnswers(d, a, {}, true);
      const seen = new Set(san.walk.counted);
      for (const id of Object.keys(san.answers)) expect(seen.has(id), `seed ${s} ${id}`).toBe(true);
      // a score computed from the cleaned answers equals the score of the full walk
      expect(walk(d, san.answers).score).toBe(san.walk.score);
    }
  });

  it("score never exceeds the maximum when every score is positive", () => {
    for (const s of SEEDS) {
      const d = genDef(s);
      const w = walk(d, genAnswers(d, s, 1));
      expect(w.score).toBeLessThanOrEqual(w.maxScore + 1e-9);
      expect(w.score).toBeGreaterThanOrEqual(0);
    }
  });

  it("picking a higher scored option never lowers the score of a question that is not routed differently", () => {
    const d = FormDefinitionSchema.parse({
      title: "t",
      questions: [
        {
          id: "q1",
          type: "multiple_choice",
          title: "q",
          options: [
            { id: "a", label: "A", score: 1 },
            { id: "b", label: "B", score: 5 },
          ],
        },
      ],
      endings: [{ id: "e", title: "e" }],
    });
    expect(walk(d, { q1: "b" }).score).toBeGreaterThan(walk(d, { q1: "a" }).score);
  });

  it("recall fills known values, empties unknown ones and never expands twice", () => {
    for (const s of SEEDS) {
      const d = genDef(s);
      const a = genAnswers(d, s);
      const w = walk(d, a);
      const out = recall("Hi {{name|friend}}, {{q1}} {{nope}} {{score}} {{var.bonus}}", d, w.ctx);
      expect(out).not.toContain("{{");
      expect(out.startsWith("Hi ")).toBe(true);
    }
    const d = genDef(1);
    const ctx = emptyCtx();
    ctx.answers = { q1: "{{score}} {{q2}}", q2: "secret" };
    const out = recall("{{q1}}", d, ctx);
    expect(out).toBe("{{score}} {{q2}}");
  });

  it("knock-outs flag but never block or end the form", () => {
    for (const s of SEEDS.slice(0, 100)) {
      const d = genDef(s);
      d.questions[0].knockout = { op: "equals", value: "never-matches" };
      const a = genAnswers(d, s, 1);
      const withKo = walk(d, a);
      d.questions[0].knockout = undefined;
      const without = walk(d, a);
      expect(withKo.complete).toBe(without.complete);
      expect(withKo.ending?.id).toBe(without.ending?.id);
      expect(withKo.path).toEqual(without.path);
      if (withKo.path.includes("q1")) expect(withKo.knockedOut).toContain("q1");
    }
  });

  it("lenient walk lists every missing required question", () => {
    const d = FormDefinitionSchema.parse({
      title: "t",
      questions: [
        { id: "a", type: "short_text", title: "a", required: true },
        { id: "b", type: "short_text", title: "b", required: true },
        { id: "c", type: "short_text", title: "c" },
      ],
      endings: [{ id: "e", title: "e" }],
    });
    expect(walk(d, {}).missing).toEqual(["a"]);
    expect(walk(d, {}, {}, { lenient: true }).missing).toEqual(["a", "b"]);
    expect(walk(d, { a: "x", b: "y" }).complete).toBe(true);
  });
});

describe("conditions", () => {
  const ctx = emptyCtx({ source: "linkedin" });
  ctx.answers = { n: 7, t: "Hello World", m: ["a", "c"], yn: true, e: "" };
  ctx.score = 12;
  ctx.vars = { x: 3 };
  const T = (c: Parameters<typeof evalCondition>[0]) => evalCondition(c, ctx);
  it("covers every operator", () => {
    expect(T({ ref: "n", op: "equals", value: 7 })).toBe(true);
    expect(T({ ref: "n", op: "gt", value: 7 })).toBe(false);
    expect(T({ ref: "n", op: "between", value: [5, 9] })).toBe(true);
    expect(T({ ref: "t", op: "contains", value: "world" })).toBe(true);
    expect(T({ ref: "t", op: "starts_with", value: "hell" })).toBe(true);
    expect(T({ ref: "t", op: "not_contains", value: "zzz" })).toBe(true);
    expect(T({ ref: "m", op: "equals", value: "c" })).toBe(true);
    expect(T({ ref: "m", op: "in", value: ["z", "a"] })).toBe(true);
    expect(T({ ref: "yn", op: "equals", value: "yes" })).toBe(true);
    expect(T({ ref: "e", op: "is_empty" })).toBe(true);
    expect(T({ ref: "missing", op: "is_empty" })).toBe(true);
    expect(T({ ref: "t", op: "not_empty" })).toBe(true);
    expect(T({ ref: "score", op: "gte", value: 12 })).toBe(true);
    expect(T({ ref: "var.x", op: "equals", value: 3 })).toBe(true);
    expect(T({ ref: "hidden.source", op: "equals", value: "linkedin" })).toBe(true);
    expect(
      T({ all: [{ ref: "n", op: "gt", value: 1 }, { not: { ref: "n", op: "gt", value: 100 } }] }),
    ).toBe(true);
    expect(
      T({
        any: [
          { ref: "n", op: "lt", value: 1 },
          { ref: "n", op: "lt", value: 10 },
        ],
      }),
    ).toBe(true);
    expect(T(undefined)).toBe(true);
  });
  it("a number compared with text never throws and is false", () => {
    expect(T({ ref: "t", op: "gt", value: 3 })).toBe(false);
    expect(T({ ref: "n", op: "gt", value: "abc" })).toBe(false);
  });
});

describe("endings by score and the next step", () => {
  const d = FormDefinitionSchema.parse({
    title: "t",
    questions: [
      { id: "q1", type: "rating", title: "rate", required: true, steps: 5, weight: 2 },
      { id: "q2", type: "short_text", title: "more" },
    ],
    endings: [
      { id: "book", title: "Book", when: { ref: "score", op: "gte", value: 8 } },
      { id: "thanks", title: "Thanks" },
    ],
  });
  it("picks the ending on the boundary", () => {
    expect(walk(d, { q1: 4 }).ending?.id).toBe("book");
    expect(walk(d, { q1: 3 }).ending?.id).toBe("thanks");
  });
  it("nextStep moves on, stays when required is empty and ends", () => {
    expect(nextStep(d, { q1: 4 }, {}, "q1")).toEqual({ kind: "question", id: "q2" });
    expect(nextStep(d, {}, {}, "q1")).toEqual({ kind: "stay" });
    const end = nextStep(d, { q1: 4 }, {}, "q2");
    expect(end.kind).toBe("ending");
  });
});

describe("answer checks", () => {
  const q = (o: Partial<Question>): Question =>
    ({ id: "x", type: "short_text", title: "t", required: false, jumps: [], ...o }) as Question;
  const ok = (qq: Question, v: unknown) => normaliseAnswer(qq, v);
  it("email, phone, number, website, date", () => {
    expect(ok(q({ type: "email" }), " A@Example.COM ")).toEqual({
      ok: true,
      value: "a@example.com",
    });
    expect(ok(q({ type: "email" }), "nope").ok).toBe(false);
    expect(ok(q({ type: "phone" }), "+91 98765-43210")).toEqual({
      ok: true,
      value: "+919876543210",
    });
    expect(ok(q({ type: "phone" }), "9876543210").ok).toBe(false);
    expect(ok(q({ type: "number", min: 1, max: 5 }), "6").ok).toBe(false);
    expect(ok(q({ type: "number" }), "abc").ok).toBe(false);
    expect(ok(q({ type: "website" }), "example.com")).toEqual({
      ok: true,
      value: "https://example.com/",
    });
    expect(ok(q({ type: "website" }), "javascript:alert(1)").ok).toBe(false);
    expect(ok(q({ type: "date" }), "2026-02-30").ok).toBe(false);
    expect(ok(q({ type: "date" }), "2026-02-28").ok).toBe(true);
  });
  it("choices, ranking, matrix, contact", () => {
    const opts = [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ];
    expect(ok(q({ type: "multiple_choice", options: opts }), "z").ok).toBe(false);
    expect(
      ok(q({ type: "multiple_choice", options: opts, allowOther: true }), "other:Chef"),
    ).toEqual({ ok: true, value: "other:Chef" });
    expect(ok(q({ type: "multiple_choice", options: opts, maxChoices: 1 }), ["a", "b"]).ok).toBe(
      false,
    );
    expect(ok(q({ type: "multiple_choice", options: opts, maxChoices: 2 }), ["a", "b"])).toEqual({
      ok: true,
      value: ["a", "b"],
    });
    expect(ok(q({ type: "ranking", options: opts }), ["b", "a"]).ok).toBe(true);
    expect(ok(q({ type: "ranking", options: opts }), ["b", "b"]).ok).toBe(false);
    const m = q({
      type: "matrix",
      rows: [{ id: "r1", label: "R" }],
      columns: [{ id: "c1", label: "C" }],
    });
    expect(ok(m, { r1: "c1" })).toEqual({ ok: true, value: { r1: "c1" } });
    expect(ok(m, { r1: "zz" }).ok).toBe(false);
    expect(
      ok(q({ type: "contact", parts: ["first_name", "email"] }), {
        first_name: "Asha",
        email: "bad",
      }).ok,
    ).toBe(false);
  });
  it("strips invisible characters and caps length", () => {
    expect(cleanText("a​b‮c")).toBe("abc");
    expect(ok(q({ maxLength: 5 }), "123456").ok).toBe(false);
    expect(ok(q({}), "ig​nore")).toEqual({ ok: true, value: "ignore" });
  });
  it("unknown ids and wrong shapes are dropped without throwing", () => {
    const d = genDef(3);
    const san = sanitiseAnswers(
      d,
      { zzz: "x", q1: { nested: { a: 1 } }, q2: [1, 2, 3] },
      {},
      false,
    );
    expect(san.answers.zzz).toBeUndefined();
    expect(() => sanitiseAnswers(d, null as never, {}, true)).not.toThrow();
    expect(() => sanitiseAnswers(d, [] as never, {}, true)).not.toThrow();
  });
});

describe("definition checks", () => {
  const base = () => ({
    title: "t",
    questions: [
      { id: "q1", type: "short_text", title: "one" },
      { id: "q2", type: "short_text", title: "two" },
    ],
    endings: [{ id: "e", title: "e" }],
  });
  it("refuses backward jumps, unknown targets and unknown recall", () => {
    const b = base() as never as Record<string, unknown[]>;
    (b.questions[1] as Record<string, unknown>).jumps = [
      { when: { ref: "q2", op: "not_empty" }, to: "q1" },
    ];
    expect(
      validateDefinition(FormDefinitionSchema.parse(b)).some((i) => i.message.includes("forward")),
    ).toBe(true);
    const c = base() as never as Record<string, unknown[]>;
    (c.questions[0] as Record<string, unknown>).title = "Hi {{nobody}}";
    expect(validateDefinition(FormDefinitionSchema.parse(c)).some((i) => i.path === "recall")).toBe(
      true,
    );
    const e = base() as never as Record<string, unknown[]>;
    (e.questions[0] as Record<string, unknown>).jumps = [
      { when: { ref: "q1", op: "not_empty" }, to: "end:ghost" },
    ];
    expect(hasErrors(validateDefinition(FormDefinitionSchema.parse(e)))).toBe(true);
  });
  it("a form that creates candidates needs consent and a way to reach the person", () => {
    const d = FormDefinitionSchema.parse(base());
    const issues = validateDefinition(d, { wiring: "application" });
    expect(issues.some((i) => i.path === "consent")).toBe(true);
    expect(issues.some((i) => i.path === "contact")).toBe(true);
  });
  it("warns when a knock-out ending tells the candidate they failed", () => {
    const b = base() as never as { endings: Record<string, unknown>[] };
    b.endings.push({
      id: "ko",
      title: "Unfortunately no",
      message: "",
      kind: "knockout",
      when: { ref: "knockouts", op: "gt", value: 0 },
    });
    const w = validateDefinition(FormDefinitionSchema.parse(b)).filter(
      (i) => i.level === "warning",
    );
    expect(w.some((i) => i.message.includes("flag"))).toBe(true);
  });
  it("failsKnockout is a pure answer check", () => {
    const qq = {
      id: "k",
      type: "yes_no",
      title: "t",
      required: true,
      jumps: [],
      knockout: { op: "equals", value: "yes" },
    } as Question;
    expect(failsKnockout(qq, true)).toBe(false);
    expect(failsKnockout(qq, false)).toBe(true);
    expect(failsKnockout(qq, undefined)).toBe(true);
    const n = { ...qq, type: "number", knockout: { op: "gte", value: 2 } } as Question;
    expect(failsKnockout(n, 3)).toBe(false);
    expect(failsKnockout(n, 1)).toBe(true);
  });
  void rng;
});

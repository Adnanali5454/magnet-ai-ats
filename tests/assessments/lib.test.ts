import { describe, expect, it } from "vitest";
import {
  codeSimilarity,
  percentOf,
  scoreChoice,
  scoreSituational,
  scoreTyping,
  seeded,
  shuffled,
  similarity,
  typingMetrics,
} from "../../src/lib/assessments";

describe("scoring maths", () => {
  it("single choice: right earns the points, wrong costs only with negative marking", () => {
    expect(scoreChoice("mcq_single", ["a"], ["a"], 2, 0)).toBe(2);
    expect(scoreChoice("mcq_single", ["a"], ["b"], 2, 0)).toBe(-0);
    expect(scoreChoice("mcq_single", ["a"], ["b"], 4, 0.25)).toBe(-1);
    expect(scoreChoice("mcq_single", ["a"], [], 4, 0.25)).toBe(0);
  });
  it("multiple choice: partial credit for right picks, wrong picks cancel them", () => {
    expect(scoreChoice("mcq_multiple", ["a", "b"], ["a", "b"], 2, 0)).toBe(2);
    expect(scoreChoice("mcq_multiple", ["a", "b"], ["a"], 2, 0)).toBe(1);
    expect(scoreChoice("mcq_multiple", ["a", "b"], ["a", "c"], 2, 0)).toBe(0);
    expect(scoreChoice("mcq_multiple", ["a", "b"], ["c", "d"], 2, 0.5)).toBe(-1);
  });
  it("situational: the picked response earns its share of the points", () => {
    const shares = { a: 100, b: 40, c: 0 };
    expect(scoreSituational(shares, ["a"], 5)).toBe(5);
    expect(scoreSituational(shares, ["b"], 5)).toBe(2);
    expect(scoreSituational(shares, ["c"], 5)).toBe(0);
    expect(scoreSituational(shares, [], 5)).toBe(0);
    expect(scoreSituational(shares, ["zzz"], 5)).toBe(0);
  });
  it("percentOf never divides by zero", () => {
    expect(percentOf(5, 0)).toBe(0);
    expect(percentOf(5, 10)).toBe(50);
  });
});

describe("typing", () => {
  const passage = "the quick brown fox";
  it("measures words per minute and accuracy by position", () => {
    const m = typingMetrics(passage, "the quick brown fox", 60_000);
    expect(m.accuracy).toBe(100);
    expect(Math.round(m.wpm)).toBe(4);
    const bad = typingMetrics(passage, "the quack brown fix", 60_000);
    expect(bad.accuracy).toBeLessThan(100);
  });
  it("passes only when both the speed and the accuracy bars are met", () => {
    const fast = typingMetrics(passage, passage, 6_000);
    expect(scoreTyping(fast, { min_wpm: 10, min_accuracy: 90 }, 4)).toBeGreaterThan(0);
    expect(scoreTyping(fast, { min_wpm: 500, min_accuracy: 90 }, 4)).toBeLessThan(4);
  });
});

describe("random draws and similarity", () => {
  it("a seed always gives the same order, a different seed another", () => {
    const items = Array.from({ length: 20 }, (_, i) => i);
    expect(shuffled(items, seeded("x"))).toEqual(shuffled(items, seeded("x")));
    expect(shuffled(items, seeded("x"))).not.toEqual(shuffled(items, seeded("y")));
    expect([...shuffled(items, seeded("x"))].sort((a, b) => a - b)).toEqual(items);
  });
  it("text similarity ignores case, spacing and punctuation", () => {
    expect(
      similarity("An index speeds up lookups.", "an  index SPEEDS up lookups"),
    ).toBeGreaterThan(0.95);
    expect(similarity("An index speeds up lookups", "Bananas are yellow fruit")).toBeLessThan(0.3);
  });
  it("code similarity sees through renamed variables", () => {
    const a = "def add(x, y):\n    total = x + y\n    return total\n";
    const b = "def plus(p, q):\n    result = p + q\n    return result\n";
    const c = "print('hello world')";
    expect(codeSimilarity(a, b)).toBeGreaterThan(0.85);
    expect(codeSimilarity(a, c)).toBeLessThan(0.5);
  });
});

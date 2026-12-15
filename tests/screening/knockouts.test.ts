import { describe, expect, it } from "vitest";
import {
  evaluateKnockout,
  evaluateQuestion,
  type KnockoutFacts,
} from "../../src/server/screening/knockouts";
import type { RubricKnockout } from "../../src/lib/screening";

const facts = (over: Partial<KnockoutFacts> = {}): KnockoutFacts => ({
  city: null,
  totalExperienceMonths: null,
  noticePeriodDays: null,
  skills: [],
  answers: [],
  ...over,
});
const auth: RubricKnockout = {
  key: "wa",
  type: "work_authorisation",
  label: "Right to work",
  params: {},
};
const wa = (answer: string) =>
  evaluateKnockout(
    auth,
    facts({ answers: [{ question: "Are you authorised to work here?", answer }] }),
  ).result;

describe("work authorisation answers", () => {
  it("fails negated answers that start with I do or I have", () => {
    for (const a of [
      "I do not have the right to work",
      "I do not",
      "I have no work permit",
      "No",
      "I don't",
    ])
      expect(wa(a), a).toBe("fail");
  });
  it("passes clear yes and treats conditional or unsure answers as unknown", () => {
    expect(wa("Yes")).toBe("pass");
    expect(wa("I have the right to work")).toBe("pass");
    expect(wa("Yes, but I need sponsorship")).toBe("unknown");
    expect(wa("Not sure")).toBe("unknown");
  });
});

describe("location knock-out", () => {
  const loc = (remote: boolean): RubricKnockout => ({
    key: "l",
    type: "location",
    label: "City",
    params: { cities: ["Pune"], remote_ok: remote },
  });
  it("a remote-friendly role does not fail an out-of-town candidate", () => {
    expect(evaluateKnockout(loc(true), facts({ city: "Chennai" })).result).toBe("pass");
  });
  it("an on-site role still fails them, and a negated relocation answer does not pass", () => {
    expect(evaluateKnockout(loc(false), facts({ city: "Chennai" })).result).toBe("fail");
    const r = evaluateKnockout(
      loc(false),
      facts({
        city: "Chennai",
        answers: [{ question: "Can you relocate?", answer: "I do not want to" }],
      }),
    );
    expect(r.result).toBe("fail");
  });
});

describe("form question knock-outs match whole words", () => {
  const ko = (expected: string): RubricKnockout => ({
    key: "q",
    type: "skill",
    label: "q",
    params: { question: "Q?", expected },
  });
  const ev = (expected: string, answer: string) =>
    evaluateQuestion(ko(expected), facts({ answers: [{ question: "Q?", answer }] })).result;
  it("Not sure does not satisfy No, yesterday does not satisfy Yes", () => {
    expect(ev("No", "Not sure")).toBe("fail");
    expect(ev("Yes", "yesterday")).toBe("fail");
    expect(ev("Yes", "Yes, absolutely")).toBe("pass");
    expect(ev("Yes", "yes")).toBe("pass");
    expect(ev("", "anything")).toBe("unknown");
  });
});

describe("yes / no reading: a negation never beats a clear yes", () => {
  const table: [string, string][] = [
    ["Yes", "pass"],
    ["Yes, I am authorised and do not need sponsorship", "pass"],
    ["Yes, no restrictions", "pass"],
    ["Yes. I do not require a visa.", "pass"],
    ["I do not require a visa, I am a citizen", "pass"],
    ["I am a citizen and need no sponsorship", "pass"],
    ["No problem, happy to relocate", "pass"],
    ["No worries, I am authorised", "pass"],
    ["I am authorised, without any visa condition", "pass"],
    ["Yes, but I need sponsorship", "unknown"],
    ["Yes, I will need a visa", "unknown"],
    ["Not sure", "unknown"],
    ["Maybe", "unknown"],
    ["No", "fail"],
    ["No, I am not authorised", "fail"],
    ["I am not authorised", "fail"],
    ["I do not have the right to work", "fail"],
    ["I have no work permit", "fail"],
    ["I don't", "fail"],
    ["Never", "fail"],
  ];
  for (const [answer, want] of table)
    it(`"${answer}" is ${want}`, () => expect(wa(answer)).toBe(want));

  it("a 'do you require' question reads No as the good answer and Yes as one for a person", () => {
    const req = (answer: string) =>
      evaluateKnockout(
        auth,
        facts({ answers: [{ question: "Do you require visa sponsorship?", answer }] }),
      ).result;
    expect(req("No")).toBe("pass");
    expect(req("No, I do not need it")).toBe("pass");
    expect(req("Yes")).toBe("unknown");
    expect(req("Not sure")).toBe("unknown");
  });

  it("location: 'No problem' passes, a plain no does not", () => {
    const loc: RubricKnockout = {
      key: "l",
      type: "location",
      label: "City",
      params: { cities: ["Pune"], remote_ok: false },
    };
    const run = (answer: string) =>
      evaluateKnockout(
        loc,
        facts({ city: "Chennai", answers: [{ question: "Can you relocate?", answer }] }),
      ).result;
    expect(run("No problem, happy to relocate")).toBe("pass");
    expect(run("Yes, no restrictions")).toBe("pass");
    expect(run("No")).toBe("fail");
    expect(run("I do not want to")).toBe("fail");
  });
});

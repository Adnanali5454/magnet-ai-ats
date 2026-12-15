import { describe, expect, it } from "vitest";
import { mergeAdjacent, parseLmsText, parseVtt } from "../../src/server/transcripts/parse";
import { guessRoles, talkTime, withRoles } from "../../src/server/transcripts/speakers";
import { chunkSegments, stripName, termsOf } from "../../src/server/transcripts/ingest";
import { delayAfter } from "../../src/server/transcripts/fetch";
import { scriptToSegments, sentencesToSegments, mockStt } from "../../src/server/transcripts/stt";
import { lmsText, teamsVtt, SCRIPT } from "./fixtures";

describe("provider formats", () => {
  it("parses WebVTT with voice tags and times", () => {
    const s = parseVtt(teamsVtt);
    expect(s).toHaveLength(SCRIPT.length);
    expect(s[0]).toMatchObject({ speaker: "Ivan Interviewer", startMs: 5000, endMs: 14000 });
    expect(s[1].text).toContain("Figma");
    expect(s.every((x) => !x.text.includes("<"))).toBe(true);
  });
  it("handles cues without a speaker, entities and hour stamps", () => {
    const s = parseVtt(
      "WEBVTT\n\n01:02:03.500 --> 01:02:05.000\nhello &amp; welcome\n\nnot a cue\n",
    );
    expect(s).toEqual([
      { speaker: null, startMs: 3_723_500, endMs: 3_725_000, text: "hello & welcome" },
    ]);
  });
  it("parses LMS lines and ends each turn where the next begins", () => {
    const s = parseLmsText(lmsText);
    expect(s).toHaveLength(SCRIPT.length);
    expect(s[0]).toMatchObject({ speaker: "Ivan Interviewer", startMs: 5000, endMs: 15000 });
    expect(s[s.length - 1].endMs).toBeGreaterThan(s[s.length - 1].startMs);
    expect(parseLmsText("garbage\n[1:02:03] A: hi")[0].startMs).toBe(3_723_000);
  });
  it("merges close turns of one speaker only", () => {
    const m = mergeAdjacent([
      { speaker: "A", startMs: 0, endMs: 1000, text: "one" },
      { speaker: "A", startMs: 1500, endMs: 2000, text: "two" },
      { speaker: "B", startMs: 2100, endMs: 3000, text: "three" },
      { speaker: "A", startMs: 9000, endMs: 9500, text: "four" },
    ]);
    expect(m.map((x) => x.text)).toEqual(["one two", "three", "four"]);
  });
});

describe("speakers and talk time", () => {
  it("matches names to roles and leaves strangers as other; a person's choice wins", () => {
    const r = guessRoles(
      ["Ivan Interviewer", "Dana Rao", "Priya Nair", "Dial-in 3"],
      ["Ivan Interviewer"],
      "Priya Nair",
      { "Dial-in 3": "candidate" },
    );
    expect(r["Ivan Interviewer"]).toBe("interviewer");
    expect(r["Priya Nair"]).toBe("candidate");
    expect(r["Dial-in 3"]).toBe("candidate");
    expect(r["Dana Rao"]).toBe("other");
    expect(guessRoles(["Interviewer", "Dev Host"], [], "Someone Else")).toEqual({
      Interviewer: "interviewer",
      "Dev Host": "interviewer",
    });
  });
  it("computes talk time and the ratio from labelled turns", () => {
    const segs = withRoles(parseLmsText(lmsText), {
      "Ivan Interviewer": "interviewer",
      "Priya Nair": "candidate",
    });
    const tt = talkTime(segs);
    expect(tt.candidate_ms).toBeGreaterThan(tt.interviewer_ms);
    expect(tt.candidate_share).toBeGreaterThan(0.5);
    expect(tt.ratio).toBeLessThan(1);
    expect(talkTime([]).candidate_share).toBeNull();
  });
});

describe("search index helpers", () => {
  it("terms drop the candidate's name and stop words, and repeat nothing", () => {
    const t = termsOf(
      "Priya Nair built Figma prototypes. Priya built prototypes again",
      "Priya Nair",
    );
    expect(t).not.toMatch(/priya|nair/);
    expect(t.split(" ").filter((w) => w === "prototypes")).toHaveLength(1);
    expect(t).toContain("figma");
    expect(stripName("Hello Priya, this is Nair", "Priya Nair")).toBe(
      "Hello the candidate, this is the candidate",
    );
  });
  it("chunks by count and size and covers every segment once", () => {
    const segs = Array.from({ length: 14 }, (_, i) => ({
      text: `turn ${i}`,
      startMs: i * 1000,
      endMs: i * 1000 + 900,
    }));
    const c = chunkSegments(segs, 6);
    expect(c.map((x) => [x.from, x.to])).toEqual([
      [0, 5],
      [6, 11],
      [12, 13],
    ]);
  });
  it("retry delays start short and grow, never below a minute", () => {
    expect(delayAfter(1)).toBe(3);
    expect(delayAfter(4)).toBe(5);
    expect(delayAfter(99)).toBe(1440);
    expect([1, 2, 3, 4, 5, 6, 7].every((n) => delayAfter(n) >= delayAfter(1))).toBe(true);
  });
});

describe("speech to text (mock)", () => {
  it("reads a script as text and labels a placeholder for real audio", async () => {
    expect(scriptToSegments("A: hello there\nB: hi")).toHaveLength(2);
    const a = await mockStt.transcribe({
      data: new TextEncoder().encode("Interviewer: Hi there friend\nCandidate: Hello"),
      filename: "x.txt",
      contentType: "text/plain",
    });
    expect(a.segments.map((s) => s.speaker)).toEqual(["Interviewer", "Candidate"]);
    const b = await mockStt.transcribe({
      data: new Uint8Array(40_000),
      filename: "x.mp3",
      contentType: "audio/mpeg",
    });
    expect(b.segments[0].text).toMatch(/mock transcript/);
    expect(sentencesToSegments("One. Two! Three?", 9, "S")).toHaveLength(3);
  });
});

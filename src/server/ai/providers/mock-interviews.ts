/**
 * Deterministic mock for the interview_insights task: simple word rules over the transcript lines `[#12 03:41] Candidate: words`.
 * It exists so the whole feature runs and is tested offline. It is labelled "Mock AI" in the UI and is never a judgement of a person.
 */
interface Crit {
  key: string;
  label: string;
  description?: string | null;
}
interface In {
  interviewType: string;
  jobTitle: string;
  criteria: Crit[];
  guideQuestions: string[];
  transcript: string;
}
interface Turn {
  seg: number;
  role: string;
  text: string;
}

const STOP = new Set(
  "about after again also because been before being could does doing each from have into just like more most much only other over same some such than that their them then there these they this very want what when where which while with would your their".split(
    " ",
  ),
);
const words = (t: string) =>
  (t.toLowerCase().match(/[\p{L}\p{N}+#]{4,}/gu) ?? []).filter((w) => !STOP.has(w));
const stem = (w: string) => w.replace(/(ing|ed|es|s)$/, "");

export function parseTurns(transcript: string): Turn[] {
  const out: Turn[] = [];
  for (const line of transcript.split("\n")) {
    const m = /^\[#(\d+)[^\]]*\]\s*([A-Za-z ]{3,20}):\s*(.*)$/.exec(line);
    if (m) out.push({ seg: Number(m[1]), role: m[2].trim(), text: m[3].trim() });
  }
  return out;
}
const sentenceWith = (text: string, hit: (s: string) => boolean) => {
  const ss = text.split(/(?<=[.!?])\s+/);
  return (ss.find(hit) ?? ss[0] ?? text).slice(0, 220);
};

export function mockInterviewInsights(i: In) {
  const turns = parseTurns(i.transcript);
  const cand = turns.filter((t) => t.role === "Candidate");
  const inter = turns.filter((t) => t.role === "Interviewer");
  const kw = (c: Crit) => [...new Set(words(`${c.label} ${c.description ?? ""}`).map(stem))];

  const criteria = i.criteria.map((c) => {
    const keys = kw(c);
    const hits = cand
      .map((t) => ({ t, n: keys.filter((k) => stem(t.text.toLowerCase()).includes(k)).length }))
      .filter((x) => x.n > 0)
      .sort((a, b) => b.n - a.n || a.t.seg - b.t.seg);
    const total = hits.reduce((n, h) => n + h.n, 0);
    return {
      key: c.key,
      score: total === 0 ? null : Math.min(5, 2 + Math.min(3, total)),
      confidence: total === 0 ? 0.1 : Math.min(0.9, 0.3 + 0.15 * total),
      evidence: hits.slice(0, 2).map((h) => ({
        quote: sentenceWith(h.t.text, (s) => keys.some((k) => stem(s.toLowerCase()).includes(k))),
        seg: h.t.seg,
      })),
    };
  });

  const strong =
    /\b(built|led|launched|reduced|increased|shipped|owned|saved|grew|improved|delivered)\b|\d+\s?%|\b\d{2,}\b/i;
  const weak = /\b(not sure|don'?t know|struggled|never done|no experience|difficult for me)\b/i;
  const keyMoments = [
    ...cand
      .filter((t) => strong.test(t.text))
      .slice(0, 4)
      .map((t) => ({
        seg: t.seg,
        kind: "strength",
        label: "Concrete result or ownership",
        quote: sentenceWith(t.text, (s) => strong.test(s)),
      })),
    ...cand
      .filter((t) => weak.test(t.text))
      .slice(0, 2)
      .map((t) => ({
        seg: t.seg,
        kind: "concern",
        label: "Hesitation or a gap",
        quote: sentenceWith(t.text, (s) => weak.test(s)),
      })),
    ...cand
      .filter((t) => t.text.includes("?"))
      .slice(0, 1)
      .map((t) => ({
        seg: t.seg,
        kind: "question",
        label: "The candidate asked a question",
        quote: sentenceWith(t.text, (s) => s.includes("?")),
      })),
  ].sort((a, b) => a.seg - b.seg);

  const asked = inter
    .filter((t) => t.text.includes("?"))
    .map((t) => {
      const q = sentenceWith(t.text, (s) => s.includes("?"));
      const best = i.criteria
        .map((c) => ({ c, n: kw(c).filter((k) => stem(q.toLowerCase()).includes(k)).length }))
        .sort((a, b) => b.n - a.n)[0];
      return { seg: t.seg, text: q, criterionKey: best && best.n > 0 ? best.c.key : null };
    });

  const top = [...new Map(words(cand.map((t) => t.text).join(" ")).map((w) => [w, 0])).keys()];
  const freq = new Map<string, number>();
  for (const w of words(cand.map((t) => t.text).join(" "))) freq.set(w, (freq.get(w) ?? 0) + 1);
  const topics = [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 4)
    .map((x) => x[0]);
  void top;
  const lead = cand[0] ? sentenceWith(cand[0].text, () => true) : "";
  const summary = [
    `${i.interviewType.replace("_", " ")} for ${i.jobTitle}: ${turns.length} turns, ${asked.length} questions from the interviewer.`,
    topics.length
      ? `The candidate mostly talked about ${topics.join(", ")}.`
      : "The candidate said very little that is on topic.",
    lead ? `They opened with: "${lead}"` : "",
  ]
    .filter(Boolean)
    .join("\n");

  return {
    summary,
    keyMoments,
    criteria,
    candidateQuestions: cand
      .filter((t) => t.text.includes("?"))
      .slice(0, 5)
      .map((t) => ({ seg: t.seg, text: sentenceWith(t.text, (s) => s.includes("?")) })),
    questionsAsked: asked,
    redFlags: cand
      .filter((t) =>
        /\b(fired|terminated|left without|no notice|lied|never finished|gap of)\b/i.test(t.text),
      )
      .slice(0, 3)
      .map((t) => ({
        seg: t.seg,
        label: "Worth a follow up question",
        quote: sentenceWith(t.text, (s) =>
          /fired|terminated|left without|no notice|lied|never finished|gap of/i.test(s),
        ),
      })),
    followUps: criteria
      .map((c, n) => ({ c, label: i.criteria[n].label }))
      .filter((x) => x.c.score === null || x.c.confidence < 0.5)
      .map((x) => `Ask for a concrete example of ${x.label.toLowerCase()}.`),
  };
}

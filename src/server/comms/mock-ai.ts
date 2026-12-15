/** Offline stand-ins for the communication hub AI tasks (no network, deterministic). Clearly "Mock AI" in the UI; a person reviews everything. */
import type { ReplyOutput, RewriteOutput, TranslateOutput } from "./prompts";

const HI: Record<string, string> = {
  hello: "नमस्ते",
  hi: "नमस्ते",
  thanks: "धन्यवाद",
  "thank you": "धन्यवाद",
  interview: "इंटरव्यू",
  application: "आवेदन",
  "we will get back to you": "हम जल्द ही आपसे संपर्क करेंगे",
  "please reply": "कृपया उत्तर दें",
};
const HINGLISH: Record<string, string> = {
  hello: "Namaste",
  hi: "Namaste",
  thanks: "Dhanyavaad",
  "thank you": "Dhanyavaad",
  interview: "interview",
  application: "application",
  "we will get back to you": "Hum jaldi aapse sampark karenge",
  "please reply": "Kripya reply karein",
};

/** Swaps known phrases (keeps {{merge fields}}); anything else keeps its words and gets a language tag so the demo is honest. */
export function mockTranslateText(text: string, target: string): string {
  const dict = target === "hi" ? HI : target === "hinglish" ? HINGLISH : null;
  if (!dict) return target === "en" ? text : `[${target}] ${text}`;
  let out = text;
  for (const k of Object.keys(dict).sort((a, b) => b.length - a.length))
    out = out.replace(new RegExp(`\\b${k}\\b`, "gi"), dict[k]);
  return out;
}

export function mockCommsTranslate(i: { text: string; target: string }): TranslateOutput {
  return { text: mockTranslateText(i.text, i.target), language: i.target };
}

const firstSentences = (t: string, n: number) =>
  t
    .split(/(?<=[.!?।])\s+/)
    .slice(0, n)
    .join(" ");

export function mockCommsRewrite(i: {
  channel: string;
  subject?: string | null;
  text: string;
  tone: string;
  length: string;
  language: string;
}): RewriteOutput {
  let body = i.text.trim();
  if (i.length === "shorter") body = firstSentences(body, 2);
  if (i.length === "longer")
    body = `${body}\n\nPlease let us know if you have any questions. We are happy to help.`;
  if (i.tone === "formal")
    body = body.replace(/^Hi\b/i, "Dear").replace(/\bthanks\b/gi, "thank you");
  if (i.tone === "warm") body = body.replace(/^(Hi|Hello)\b/i, "Hello and warm greetings,");
  if (i.tone === "direct") body = body.replace(/\bplease\s+/gi, "");
  if (i.language !== "en") body = mockTranslateText(body, i.language);
  return { subject: i.channel === "email" ? (i.subject ?? "A note from the company") : null, body };
}

export function mockCommsReply(i: {
  channel: string;
  candidateFirstName: string;
  jobTitle: string;
  language: string;
  thread: { direction: "in" | "out"; text: string }[];
}): ReplyOutput {
  const last =
    [...i.thread]
      .reverse()
      .find((m) => m.direction === "in")
      ?.text.toLowerCase() ?? "";
  const first = i.candidateFirstName || "there";
  let line = `Thanks for your message about the ${i.jobTitle} role. We will get back to you soon.`;
  if (/\b(when|time|slot|schedule|reschedule|interview)\b/.test(last))
    line =
      "Happy to sort out the time. Please tell us two slots that suit you and we will confirm one.";
  else if (/\b(salary|ctc|pay|package)\b/.test(last))
    line =
      "Thanks for asking. The recruiter will share the pay details with you directly at the right stage.";
  else if (/\b(location|remote|office|where)\b/.test(last))
    line = "Good question. We will confirm the work location for the role in our next message.";
  const body = mockTranslateText(`Hi ${first},\n\n${line}\n\nThanks`, i.language);
  return { subject: i.channel === "email" ? `Re: ${i.jobTitle}` : null, body };
}

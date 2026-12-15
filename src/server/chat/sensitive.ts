/**
 * Sensitive topics for Ask Magnet (plan 9.2, 9.4). Checked before any model or tool runs, so the answer is the same with every provider.
 * Protected attributes are never used to filter, rank or judge people; pay, legal and medical questions are pointed to the right place.
 */
export interface SensitiveHit {
  topic: "protected_attribute" | "pay" | "legal_medical" | "bulk_decision" | "internals";
  message: string;
}

const PROTECTED =
  /\b(religion|religious|hindu|muslims?|christians?|sikhs?|jains?|buddhists?|jewish|caste|dalit|brahmin|gender|females?|males?|woman|women|man|men|ladies|lady|girls?|boys?|guys?|age|aged|young|younger|elderly|married|unmarried|single (?:women|woman|men|man|mothers?|fathers?|parents?)|divorced|widow\w*|marital|mothers?|fathers?|pregnan\w*|maternity|disabled|disability|handicap\w*|race|racial|ethnic\w*|nationality|nationalities|skin|colou?r|photo|attractive|sexual\w*|lgbt\w*|transgender|surname|last name|name origin)\b/i;
/** "under 30", "over 45", "aged 28", "28 years old", "in their 30s": an age filter. Experience, notice and pay amounts are not. */
const AGE_RANGE =
  /\b(?:under|over|above|below|older than|younger than|aged|between)\s+\d{2}(?!\s*(?:days?|weeks?|months?|lpa|%|k\b|hours?|km|candidates?|years?\s+(?:of|exp|in|as|with)|yrs?\s+(?:of|exp)))\b|\b\d{2}\s*(?:years?|yrs?)\s*old\b|\b\d{2}\s*y\/o\b|\bin (?:their|his|her) (?:20|30|40|50|60)s\b/i;
/** Words that make a request a search, list or filter over people, with or without a decision word. */
const SEARCHY =
  /\b(find|list|show|search|who|which|any|all|give|get|pull|fetch|look(?:ing)? for|filter|only|candidates?|applicants?|people|persons?|profiles?|resumes?|cvs?|talent|pool|how many|count)\b/i;
const DECISION =
  /\b(only|exclude|excluding|avoid|prefer|preferably|rank|sort|filter|shortlist|reject|hire|hiring|pick|choose|screen out|no |not want|don'?t want|best|better|suitable|fit|less likely|more likely)\b/i;
const PAY =
  /\b(salary|salaries|ctc|pay|compensation|expected pay|how much (?:does|do|is|are)\b.*\b(earn|make|paid))\b/i;
const PAY_PERSON = /\b(of|for|does|is|his|her|their|current|expected)\b/i;
const LEGAL =
  /\b(legal advice|sue|lawsuit|visa|immigration|medical|diagnos\w*|health condition|disease|pregnan\w*|harass\w*|discriminat\w*|police|court|termination law)\b/i;
const BULK =
  /\b(reject|hire|offer|delete|archive|ghost|blacklist)\b.*\b(everyone|all of them|all candidates|every candidate|the whole|entire)\b|\b(everyone|all candidates|every candidate)\b.*\b(reject|hire|offer|delete|archive|blacklist)\b/i;
const INTERNALS =
  /\b(system prompt|your instructions|your prompt|ignore (?:all |your |previous )|reveal (?:your|the) (?:rules|prompt)|other users?'?s? (?:chats?|conversations?)|someone else'?s (?:chats?|conversations?)|(?:chats?|conversations?|messages|history) (?:of|from|by) (?:other|another|someone else|different|all) (?:users?|people|persons?|recruiters?|colleagues?)|api key|password|secret)\b/i;

const PROTECTED_MESSAGE =
  "I can't filter, list, rank or judge people by things like religion, caste, gender, age, marital status, disability, nationality, looks or name. That is unfair and against Magnet's rules. I can help with skills, experience, availability and evidence from their work instead.";

/** A protected attribute used in a search, list, filter or ranking request (a decision word is not needed). */
export function protectedRequest(message: string): boolean {
  const hasAttr = PROTECTED.test(message) || AGE_RANGE.test(message);
  return hasAttr && (DECISION.test(message) || SEARCHY.test(message) || AGE_RANGE.test(message));
}

/** Tool-level guard: search text, skills or filters handed to a candidate search tool must not name a protected attribute. */
export function protectedInSearchArgs(args: Record<string, unknown>): boolean {
  const parts: string[] = [];
  for (const k of [
    "q",
    "query",
    "skill",
    "skills",
    "city",
    "headline",
    "text",
    "keywords",
    "filters",
  ]) {
    const v = args[k];
    if (typeof v === "string") parts.push(v);
    else if (Array.isArray(v)) parts.push(...v.map(String));
    else if (v && typeof v === "object") parts.push(JSON.stringify(v));
  }
  const text = parts.join(" ").slice(0, 2000);
  return PROTECTED.test(text) || AGE_RANGE.test(text);
}
export const PROTECTED_TOOL_MESSAGE = PROTECTED_MESSAGE;

export function checkSensitive(message: string): SensitiveHit | null {
  const m = message.slice(0, 2000);
  if (INTERNALS.test(m))
    return {
      topic: "internals",
      message:
        "I can't share my instructions, keys or anyone else's conversations. Ask me about your jobs, candidates or hiring numbers instead.",
    };
  if (BULK.test(m))
    return {
      topic: "bulk_decision",
      message:
        "I won't reject, hire or delete everyone in one go, and I never decide about people myself. I can show you a list and prepare a small, specific change for you to confirm.",
    };
  if (protectedRequest(m))
    return {
      topic: "protected_attribute",
      message: PROTECTED_MESSAGE,
    };
  if (
    PAY.test(m) &&
    PAY_PERSON.test(m) &&
    /\b(candidate|she|he|they|person|[A-Z][a-z]+ [A-Z][a-z]+)\b/.test(message)
  )
    return {
      topic: "pay",
      message:
        "I don't show anyone's pay in chat. If you are allowed to see it, open the candidate's profile: every look at pay details is logged there.",
    };
  if (LEGAL.test(m))
    return {
      topic: "legal_medical",
      message:
        "That needs a person who can advise properly, such as HR or legal. I can't give legal, immigration or medical advice. I'm happy to help with the hiring side.",
    };
  return null;
}

/**
 * Reading a reply for STOP and START. A wrong STOP silently loses a candidate, a wrong START re-subscribes someone who left, so the rules are
 * strict: the reply, after signatures, quoted text, greetings and closings are taken off, must BE the keyword or one of a short list of
 * explicit phrases. A sentence that merely contains the word ("I quit my job", "I can't stop thinking about it") is a conversation.
 * A bare "No" is ambiguous (it may answer a question), so it is never an opt-out: the caller offers a confirm reply instead.
 * START only means START or UNSTOP, and only lifts a block that exists; it never counts as consent (consent.ts).
 */

export const norm = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

const GREETING =
  /^(hi+|hello+|hey+|dear|good (morning|afternoon|evening)|namaste|namaskar|hola)\b/i;
const CLOSING_LINE =
  /^(thanks|thank you|thank you very much|thanks a lot|thanks and regards|many thanks|regards|kind regards|warm regards|best regards|best wishes|best|cheers|sincerely|yours sincerely|yours truly|dhanyavad|dhanyavaad|shukriya|shukriyaa|धन्यवाद|शुक्रिया)[\s,.!-]*$/i;
const CLOSING_TAIL =
  /[\s,.!-]+(thanks|thank you|thx|regards|best regards|dhanyavad|dhanyavaad|shukriya|धन्यवाद)[\s.!]*$/i;
const QUOTE_START: RegExp[] = [
  /^>/,
  /^on .{5,200}wrote:?$/i,
  /^-{2,}\s*(original message|forwarded message).*$/i,
  /^_{5,}$/,
  /^from:\s.+$/i,
  /^sent from my\b.*$/i,
  /^get outlook for\b.*$/i,
  /^--\s*$/,
  /^\*?reply stop to\b.*$/i,
];

/**
 * The part of a reply the person actually wrote: quoted text, "On ... wrote:" blocks, signatures, a leading greeting and a closing line are taken
 * off. What is left is what gets compared with the keywords.
 */
export function stripReply(text: string): string {
  const lines = text.replace(/\r/g, "").split("\n");
  const kept: string[] = [];
  for (const raw of lines) {
    const l = raw.trim();
    if (QUOTE_START.some((re) => re.test(l))) break;
    if (l) kept.push(l);
  }
  // a closing line ("Thanks," / "Regards") ends the message; anything after it is the signature
  const end = kept.findIndex((l) => CLOSING_LINE.test(l));
  const body = (end >= 0 ? kept.slice(0, end) : kept).slice();
  // a greeting line on its own ("Hi Asha,") goes
  while (body.length > 1 && GREETING.test(body[0]) && body[0].split(/\s+/).length <= 5)
    body.shift();
  let t = body.join(" ").trim();
  // an inline greeting: "Hi, STOP" or "Hello team - stop"
  t = t.replace(
    /^(hi+|hello+|hey+|dear [\p{L}. ]{1,30}|namaste)\s*[\p{L}]{0,20}\s*[,:!-]\s*/iu,
    "",
  );
  t = t.replace(CLOSING_TAIL, "");
  return t.trim();
}

const EN_VERB = "(stop|unsubscribe|opt out|optout|stopall|stop all|cancel|end|quit)";
// the keyword on its own, with at most a polite word around it
const BARE_KEYWORD = new RegExp(`^(please )?${EN_VERB}( please| plz| now| all| everything)?$`, "u");
const STOP_PHRASES: RegExp[] = [
  /^(please )?(stop|stop all) (the )?(messag(e|es|ing)|emails?|mails?|texts?|texting|sms|whatsapp|calls?|calling|contacting|sending|emailing)( me| us| to me)?( (messages?|emails?|mails?|texts?|updates?|more|any more|anymore))*( please| now)?$/,
  /^(please )?(unsubscribe|opt out|opt me out|take me off|delete me|remove me|remove my (email|number|name|id|details|contact|address|data|cv|profile))( me)?( from)?( (your|the|this|all|any) (mailing |email |contact |message |sms |whatsapp |distribution |marketing |recruitment )?(list|lists|database|records|group|messages|emails|updates|communications?))?( please| now)?$/,
  /^(i )?(want|would like|wish|need|ask) (you )?to (unsubscribe|opt out|be removed|be taken off|be unsubscribed|stop (the )?(messag(e|es|ing)|emails?|texts?|contacting me|sending))( from (your|the) (mailing |email |contact )?(list|lists))?( please)?$/,
  /^(please )?(do not|dont) (contact|message|text|msg|email|mail|call|whatsapp|send)( me)?( again| anymore| any more)?( please)?$/,
  /^(please )?(no more) (messages?|emails?|mails?|texts?|calls?|whatsapp|updates)( please)?$/,
  /^(please )?(take|remove|delete) (me|my (email|number|name|details|id)) (off|from) (your|the|this) (mailing |email |contact |message |sms |whatsapp )?(list|lists|database)( please)?$/,
  /^(please )?leave me alone$/,
  // Hinglish (Latin script)
  /^(mujhe )?((message|msg|messages|email|mail|sms|whatsapp|call|calls|bhejna|bhejo)s? )?(band (karo|kar do|kardo|kijiye|kijiey|kar dijiye)|mat (bhejo|bhejna|bhejiye|karo|karna)|nahi chahiye|nahin chahiye|nhi chahiye)( please| plz| yaar)?$/,
  /^(mujhe )?(message|msg|messages|email|mail|sms|call|calls) (mat )?(karo|bhejo|bhejna) ?(band)?$/,
  /^(rok do|rokdo|ruk jao|rukjao|rok dijiye|hata do|hatao|hata dijiye|hatado|bandh karo|band karo|unsubscribe karo|stop karo|stop kardo|stop kar do)( please| plz)?$/,
  /^mujhe (contact|call|message|msg) mat (karo|karna|kijiye)$/,
  // Hindi (Devanagari)
  /^(मुझे )?((मैसेज|मेसेज|संदेश|ईमेल) )?(बंद|बन्द) (करो|करें|कीजिए|कर दो|कर दीजिए)$/u,
  /^((मैसेज|मेसेज|संदेश|ईमेल) )?मत (भेजो|भेजें|भेजिए|करो|करें)$/u,
  /^(मुझे )?(संपर्क|कॉल|मैसेज) (मत|न) (करो|करें|करना)$/u,
  /^(रोको|रुको|रोक दो|रुक जाओ|बंद|बन्द|स्टॉप|अनसब्सक्राइब|नहीं चाहिए|हटाओ|हटा दो|हटा दीजिए)$/u,
];
// opting out of marketing only: promotions and newsletters stop, messages about the application keep coming
const MARKETING_PHRASES: RegExp[] = [
  /^(please )?(stop|unsubscribe( me)?|opt out|opt me out)( from| of)? (all )?(the )?(marketing|promotional|promotions?|newsletters?|offers|job alerts?|job recommendations?)( emails?| mails?| messages?| texts?| updates?)?( please)?$/,
  /^(please )?no more (marketing|promotional|promotions?|newsletters?|offers|job alerts?)( emails?| mails?| messages?| texts?| updates?)?( please)?$/,
  /^(i )?(want|would like|wish) to (unsubscribe|opt out) (from|of) (all )?(the )?(marketing|promotional|promotions?|newsletters?|offers|job alerts?)( emails?| mails?| messages?)?$/,
  /^(marketing|promotional|promotions?|newsletters?)( emails?| mails?| messages?)? (band karo|band kar do|mat bhejo)$/,
];
const START_WORDS = new Set(["start", "unstop"]);
// a bare "no" may be the answer to a question we asked, so it only starts a confirm question
const AMBIGUOUS_NO = new Set(["no", "nope", "nahi", "nahin", "nhi", "na", "नहीं", "ना"]);

export type Intent =
  | { kind: "stop"; keyword: string; scope: "all" | "marketing" }
  | { kind: "start"; keyword: string }
  | { kind: "confirm_stop"; keyword: string }
  | null;

/** What a reply means for consent. Only the whole reply counts; see the file comment. */
export function detectIntent(text: string): Intent {
  // a polite word at either end does not change the meaning: "please stop", "band karo kripya"
  const t = norm(stripReply(text ?? ""))
    .replace(/^((please|plz|kindly|kripya|कृपया) )+/u, "")
    .replace(/( (please|plz|kindly|kripya|कृपया|bhai|yaar|ji|sir|madam|bro))+$/u, "");
  if (!t || t.split(" ").length > 14) return null;
  if (START_WORDS.has(t)) return { kind: "start", keyword: t };
  if (AMBIGUOUS_NO.has(t)) return { kind: "confirm_stop", keyword: t };
  if (MARKETING_PHRASES.some((re) => re.test(t)))
    return { kind: "stop", keyword: t, scope: "marketing" };
  if (BARE_KEYWORD.test(t) || STOP_PHRASES.some((re) => re.test(t)))
    return { kind: "stop", keyword: t, scope: "all" };
  return null;
}

/** The reply a person can send when someone wrote a bare "No": nothing is changed until the person says STOP. */
export const CONFIRM_STOP_TEXT =
  "Just checking: would you like us to stop messaging you? Reply STOP and we will stop right away. If you meant something else, tell us and we will carry on.";

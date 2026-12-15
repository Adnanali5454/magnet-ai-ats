/** Languages for Magnet Forms: built in interface words (English, Hindi) plus per form translations of the form's own text. */
import type { FormDefinition, Question } from "./types";

export const UI_EN = {
  start: "Start",
  next: "Next",
  back: "Back",
  submit: "Submit",
  ok: "OK",
  pressEnter: "press Enter",
  required: "Required",
  skip: "Skip",
  yes: "Yes",
  no: "No",
  typeHere: "Type your answer here",
  otherOption: "Other",
  chooseFile: "Choose a file",
  dropFile: "Drop a file here or choose one",
  record: "Record",
  stop: "Stop",
  retake: "Record again",
  clear: "Clear",
  signHere: "Sign here",
  typedName: "Type your name",
  takes: "Takes about {n} min",
  progress: "Progress",
  saved: "Saved",
  saving: "Saving",
  resumeTitle: "Welcome back",
  resumeText: "We kept your answers. Carry on where you stopped.",
  sending: "Sending",
  chooseTime: "Choose a time",
  noTimes: "No times are free right now. We will contact you to arrange one.",
  linkedin: "Paste the link to your LinkedIn profile",
  language: "Language",
  closed: "This form is closed.",
  error: "Something went wrong. Please try again.",
  finish: "Finish",
  rankHint: "Use the arrows to put the options in order",
  of: "of",
  choose: "Choose one",
};
export type UiKey = keyof typeof UI_EN;
export const UI_HI: Record<UiKey, string> = {
  start: "शुरू करें",
  next: "आगे",
  back: "पीछे",
  submit: "जमा करें",
  ok: "ठीक है",
  pressEnter: "Enter दबाएं",
  required: "ज़रूरी",
  skip: "छोड़ें",
  yes: "हां",
  no: "नहीं",
  typeHere: "अपना उत्तर यहां लिखें",
  otherOption: "अन्य",
  chooseFile: "फ़ाइल चुनें",
  dropFile: "फ़ाइल यहां छोड़ें या चुनें",
  record: "रिकॉर्ड करें",
  stop: "रोकें",
  retake: "दोबारा रिकॉर्ड करें",
  clear: "मिटाएं",
  signHere: "यहां हस्ताक्षर करें",
  typedName: "अपना नाम लिखें",
  takes: "लगभग {n} मिनट",
  progress: "प्रगति",
  saved: "सहेजा गया",
  saving: "सहेज रहे हैं",
  resumeTitle: "फिर से स्वागत है",
  resumeText: "हमने आपके उत्तर सहेज रखे हैं। जहां रुके थे वहीं से जारी रखें।",
  sending: "भेज रहे हैं",
  chooseTime: "समय चुनें",
  noTimes: "अभी कोई समय खाली नहीं है। हम आपसे संपर्क करेंगे।",
  linkedin: "अपनी LinkedIn प्रोफ़ाइल का लिंक डालें",
  language: "भाषा",
  closed: "यह फ़ॉर्म बंद है।",
  error: "कुछ गड़बड़ हो गई। कृपया फिर कोशिश करें।",
  finish: "पूरा करें",
  rankHint: "विकल्पों को क्रम में रखने के लिए तीर का उपयोग करें",
  of: "में से",
  choose: "एक चुनें",
};
const BUILT_IN: Record<string, Record<UiKey, string>> = { en: UI_EN, hi: UI_HI };
export const LANGUAGE_NAMES: Record<string, string> = {
  en: "English",
  hi: "हिन्दी",
  mr: "मराठी",
  ta: "தமிழ்",
  te: "తెలుగు",
  bn: "বাংলা",
  gu: "ગુજરાતી",
  kn: "ಕನ್ನಡ",
  es: "Español",
  fr: "Français",
};

/** Words for the interface: form overrides (`ui.next`) beat the built in table, which falls back to English. */
export function uiText(def: Pick<FormDefinition, "translations">, lang: string) {
  const table = BUILT_IN[lang.slice(0, 2)] ?? UI_EN;
  const over = def.translations[lang] ?? {};
  return (key: UiKey, vars: Record<string, string | number> = {}) => {
    let s = over[`ui.${key}`] ?? table[key] ?? UI_EN[key];
    for (const [k, v] of Object.entries(vars)) s = s.replace(`{${k}}`, String(v));
    return s;
  };
}

/** Pick the best language for a visitor: the ?lang= value, then the browser's list, then the form default. */
export function detectLanguage(
  def: Pick<FormDefinition, "languages" | "defaultLanguage">,
  wanted: (string | undefined)[],
): string {
  for (const w of wanted) {
    if (!w) continue;
    const exact = def.languages.find((l) => l.toLowerCase() === w.toLowerCase());
    if (exact) return exact;
    const base = def.languages.find(
      (l) => l.slice(0, 2).toLowerCase() === w.slice(0, 2).toLowerCase(),
    );
    if (base) return base;
  }
  return def.defaultLanguage;
}

/** Keys a translator can fill, in reading order. */
export function translationKeys(def: FormDefinition): { key: string; source: string }[] {
  const out: { key: string; source: string }[] = [
    { key: "welcome.title", source: def.welcome.title },
    { key: "welcome.message", source: def.welcome.message },
    { key: "welcome.buttonLabel", source: def.welcome.buttonLabel },
  ];
  const visit = (q: Question) => {
    out.push({ key: `q.${q.id}.title`, source: q.title });
    if (q.description) out.push({ key: `q.${q.id}.description`, source: q.description });
    if (q.placeholder) out.push({ key: `q.${q.id}.placeholder`, source: q.placeholder });
    for (const o of q.options ?? []) out.push({ key: `q.${q.id}.option.${o.id}`, source: o.label });
    for (const r of q.rows ?? []) out.push({ key: `q.${q.id}.row.${r.id}`, source: r.label });
    for (const c of q.columns ?? []) out.push({ key: `q.${q.id}.col.${c.id}`, source: c.label });
    if (q.consent) out.push({ key: `q.${q.id}.consent`, source: q.consent.text });
    for (const c of q.children ?? []) visit(c);
  };
  def.questions.forEach(visit);
  for (const e of def.endings) {
    out.push({ key: `end.${e.id}.title`, source: e.title });
    out.push({ key: `end.${e.id}.message`, source: e.message });
  }
  return out.filter((k) => k.source);
}

/** The definition with every translated string for `lang` applied. Missing keys keep the default language text. */
export function localize(def: FormDefinition, lang: string): FormDefinition {
  const t = def.translations[lang];
  if (!t || lang === def.defaultLanguage) return def;
  const g = (key: string, fallback: string) =>
    t[key] !== undefined && t[key] !== "" ? t[key] : fallback;
  const q = (x: Question): Question => ({
    ...x,
    title: g(`q.${x.id}.title`, x.title),
    description:
      x.description === undefined ? undefined : g(`q.${x.id}.description`, x.description),
    placeholder:
      x.placeholder === undefined ? undefined : g(`q.${x.id}.placeholder`, x.placeholder),
    options: x.options?.map((o) => ({ ...o, label: g(`q.${x.id}.option.${o.id}`, o.label) })),
    rows: x.rows?.map((r) => ({ ...r, label: g(`q.${x.id}.row.${r.id}`, r.label) })),
    columns: x.columns?.map((c) => ({ ...c, label: g(`q.${x.id}.col.${c.id}`, c.label) })),
    consent: x.consent ? { ...x.consent, text: g(`q.${x.id}.consent`, x.consent.text) } : undefined,
    children: x.children?.map(q),
  });
  return {
    ...def,
    welcome: {
      ...def.welcome,
      title: g("welcome.title", def.welcome.title),
      message: g("welcome.message", def.welcome.message),
      buttonLabel: g("welcome.buttonLabel", def.welcome.buttonLabel),
    },
    questions: def.questions.map(q),
    endings: def.endings.map((e) => ({
      ...e,
      title: g(`end.${e.id}.title`, e.title),
      message: g(`end.${e.id}.message`, e.message),
    })),
  };
}

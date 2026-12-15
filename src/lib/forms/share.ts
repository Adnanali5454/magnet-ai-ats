/** Sharing helpers (pure strings): link, pre-filled link, embed snippets and share texts. The embed script lives in public/magnet-forms.js. */
export const EMBED_MODES = [
  "standard",
  "fullpage",
  "popup",
  "slider",
  "sidetab",
  "popover",
] as const;
export type EmbedMode = (typeof EMBED_MODES)[number];

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export function formLink(
  base: string,
  slug: string,
  params: Record<string, string | undefined> = {},
): string {
  const u = new URL(`${base.replace(/\/$/, "")}/f/${slug}`);
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v);
  return u.toString();
}

/** A link that fills hidden fields and answers: `answers` keys are question ids, written as `a.<id>`. */
export function prefilledLink(
  base: string,
  slug: string,
  hidden: Record<string, string | undefined>,
  answers: Record<string, string> = {},
): string {
  const params: Record<string, string> = {};
  for (const [k, v] of Object.entries(hidden)) if (v) params[k] = v;
  for (const [k, v] of Object.entries(answers)) if (v) params[`a.${k}`] = v;
  return formLink(base, slug, params);
}

export function embedSnippets(
  base: string,
  slug: string,
  label = "Apply now",
): Record<EmbedMode, string> {
  const b = base.replace(/\/$/, "");
  const url = `${b}/f/${slug}`;
  const script = `<script async src="${attr(b)}/magnet-forms.js"></script>`;
  return {
    fullpage: `<a href="${attr(url)}">${attr(label)}</a>`,
    standard: `<div data-magnet-form="${attr(slug)}" data-mode="standard" data-height="600"></div>\n${script}`,
    popup: `<button data-magnet-form="${attr(slug)}" data-mode="popup">${attr(label)}</button>\n${script}`,
    slider: `<button data-magnet-form="${attr(slug)}" data-mode="slider">${attr(label)}</button>\n${script}`,
    sidetab: `<div data-magnet-form="${attr(slug)}" data-mode="sidetab" data-label="${attr(label)}"></div>\n${script}`,
    popover: `<div data-magnet-form="${attr(slug)}" data-mode="popover" data-label="${attr(label)}"></div>\n${script}`,
  };
}

export function shareTexts(title: string, link: string) {
  return {
    whatsapp: `${title}\nFill it in here: ${link}`,
    whatsappUrl: `https://wa.me/?text=${encodeURIComponent(`${title}\nFill it in here: ${link}`)}`,
    sms: `${title}: ${link}`,
    smsUrl: `sms:?&body=${encodeURIComponent(`${title}: ${link}`)}`,
    email: { subject: title, body: `Hi,\n\nPlease fill in this form: ${link}\n\nThank you` },
  };
}

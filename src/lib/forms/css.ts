/**
 * Sandboxed custom CSS. A form owner may restyle the form, but the stylesheet is rewritten so that it can only touch the form itself:
 * every selector is scoped under the form root, nothing can load a file or a font (no url(), @import, @font-face), nothing can cover the
 * page (no fixed or sticky position, small z-index only), and old script hooks (expression, behavior, binding) are gone.
 * Unknown or unsafe rules are dropped and reported; the rest is kept. Browser safe.
 */
export interface CssResult {
  css: string;
  removed: string[];
}
const MAX = 20_000;
const SELECTOR_OK = /^[A-Za-z0-9_\-\s.#>+~,:*()[\]="'^$|]+$/;
const PROP_OK = /^-?[a-z][a-z-]{0,40}$/;
const BAD_VALUE =
  /url\s*\(|image-set|expression|javascript:|vbscript:|data:|@import|behavior|binding|\\|<|>|\/\*|var\s*\(\s*--[^)]*url/i;
const BAD_PROP =
  /^(behavior|-moz-binding|filter|backdrop-filter|pointer-events|cursor|content|src|font-face|mask|mask-image)$/;

function sanitiseDecls(body: string, removed: string[]): string {
  const out: string[] = [];
  for (const raw of body.split(";")) {
    const at = raw.indexOf(":");
    if (at < 1) continue;
    const prop = raw.slice(0, at).trim().toLowerCase();
    const value = raw.slice(at + 1).trim();
    if (!PROP_OK.test(prop) || BAD_PROP.test(prop)) {
      removed.push(`property ${prop.slice(0, 30)}`);
      continue;
    }
    if (!value || BAD_VALUE.test(value) || value.length > 300) {
      removed.push(`value of ${prop}`);
      continue;
    }
    if (prop === "position" && /fixed|sticky/i.test(value)) {
      removed.push("position fixed or sticky");
      continue;
    }
    if (prop === "z-index" && !(Number(value) <= 10)) {
      removed.push("large z-index");
      continue;
    }
    out.push(`${prop}:${value.replace(/!important/gi, "").trim()}`);
  }
  return out.join(";");
}

function scopeSelector(sel: string, scope: string): string | null {
  const s = sel.trim();
  if (!s || !SELECTOR_OK.test(s)) return null;
  if (/^(html|body|:root)$/i.test(s)) return scope;
  return `${scope} ${s.replace(/^(html|body)\s+/i, "")}`;
}

/** Split `a{...}b{...}` into [prelude, body] pairs, honouring nesting. */
function blocks(css: string): { pre: string; body: string }[] | null {
  const out: { pre: string; body: string }[] = [];
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf("{", i);
    if (open < 0) {
      if (css.slice(i).trim()) return null;
      break;
    }
    let depth = 1;
    let j = open + 1;
    while (j < css.length && depth > 0) {
      if (css[j] === "{") depth++;
      else if (css[j] === "}") depth--;
      j++;
    }
    if (depth !== 0) return null;
    out.push({ pre: css.slice(i, open).trim(), body: css.slice(open + 1, j - 1) });
    i = j;
  }
  return out;
}

function sanitiseRules(css: string, scope: string, removed: string[], depth = 0): string {
  const list = blocks(css);
  if (!list) {
    removed.push("unbalanced braces");
    return "";
  }
  const out: string[] = [];
  for (const { pre, body } of list) {
    if (pre.startsWith("@")) {
      if (/^@media\s/i.test(pre) && depth < 1 && /^[\w\s:()\-,.>=<]+$/.test(pre.slice(6))) {
        const inner = sanitiseRules(body, scope, removed, depth + 1);
        if (inner) out.push(`${pre}{${inner}}`);
      } else if (/^@keyframes\s+[\w-]{1,40}$/i.test(pre) && depth === 0) {
        const frames = blocks(body) ?? [];
        const kept = frames
          .filter((f) => /^(from|to|\d{1,3}%)(\s*,\s*(from|to|\d{1,3}%))*$/i.test(f.pre))
          .map((f) => `${f.pre}{${sanitiseDecls(f.body, removed)}}`);
        if (kept.length) out.push(`${pre}{${kept.join("")}}`);
      } else removed.push(pre.split(/\s/)[0]);
      continue;
    }
    const sels = pre
      .split(",")
      .map((s) => scopeSelector(s, scope))
      .filter((s): s is string => !!s);
    if (!sels.length || sels.length !== pre.split(",").length) {
      removed.push(`selector ${pre.slice(0, 30)}`);
      continue;
    }
    const decls = sanitiseDecls(body, removed);
    if (decls) out.push(`${sels.join(",")}{${decls}}`);
  }
  return out.join("\n");
}

export function sanitiseCss(input: string | undefined, scope = ".mf-root"): CssResult {
  const removed: string[] = [];
  if (!input || !input.trim()) return { css: "", removed };
  let css = input.slice(0, MAX).replace(/\/\*[\s\S]*?\*\//g, "");
  if (input.length > MAX) removed.push("css longer than 20000 characters was cut");
  css = css.replace(/@charset[^;]*;/gi, "");
  if (/@import/i.test(css)) removed.push("@import");
  css = css.replace(/@import[^;]*;/gi, "");
  return { css: sanitiseRules(css, scope, removed), removed: [...new Set(removed)] };
}

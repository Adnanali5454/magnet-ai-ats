/** Theme presets, colour maths (WCAG contrast) and the CSS variables a form uses. Pure and browser safe. */
import { FONT_STACKS } from "./consts";
import type { Theme } from "./types";

export const PRESETS = {
  magnet: { primary: "#001f31", background: "#f4f4f3", text: "#001f31" },
  midnight: { primary: "#fdd842", background: "#001f31", text: "#f4f4f3" },
  paper: { primary: "#8a3b12", background: "#fbf7ef", text: "#2b2118" },
  sunrise: { primary: "#8a5a00", background: "#fff8e1", text: "#001f31" },
  forest: { primary: "#166534", background: "#f0f7f1", text: "#11291a" },
} as const;

const lin = (c: number) => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
export function luminance(hex: string): number {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.replace(/./g, "$&$&") : h, 16);
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return Math.round(((x + 0.05) / (y + 0.05)) * 100) / 100;
}
/** Text colour for a button of this colour that passes AA when any does. */
export const onColor = (bg: string) =>
  contrast(bg, "#ffffff") >= contrast(bg, "#0b1210") ? "#ffffff" : "#0b1210";

export function resolveTheme(
  t: Pick<Theme, "preset" | "primary" | "background" | "text" | "font" | "radius">,
) {
  const p = PRESETS[t.preset] ?? PRESETS.magnet;
  const primary = t.primary ?? p.primary;
  const background = t.background ?? p.background;
  const text = t.text ?? p.text;
  return {
    primary,
    background,
    text,
    font: FONT_STACKS[t.font] ?? FONT_STACKS.system,
    radius: t.radius,
    onPrimary: onColor(primary),
    muted: mix(text, background, 0.62),
    border: mix(text, background, 0.2),
    soft: mix(primary, background, 0.1),
  };
}
/** Blend `a` over `b` by `amount` of a (0 to 1), as a hex colour. */
export function mix(a: string, b: string, amount: number): string {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const ch = (s: number) =>
    Math.round(((pa >> s) & 255) * amount + ((pb >> s) & 255) * (1 - amount));
  return `#${[16, 8, 0].map((s) => ch(s).toString(16).padStart(2, "0")).join("")}`;
}
export function themeStyle(t: Theme): Record<string, string> {
  const r = resolveTheme(t);
  return {
    "--mf-primary": r.primary,
    "--mf-on-primary": r.onPrimary,
    "--mf-bg": r.background,
    "--mf-text": r.text,
    "--mf-muted": r.muted,
    "--mf-border": r.border,
    "--mf-soft": r.soft,
    "--mf-font": r.font,
    "--mf-radius": `${r.radius}px`,
  };
}
/** AA checks the builder shows next to the colour pickers. */
export function themeWarnings(t: Theme): string[] {
  const r = resolveTheme(t);
  const out: string[] = [];
  if (contrast(r.text, r.background) < 4.5)
    out.push(
      `Text on background has contrast ${contrast(r.text, r.background)}:1. WCAG AA needs 4.5:1.`,
    );
  if (contrast(r.primary, r.background) < 3)
    out.push(
      `Buttons and borders on background have contrast ${contrast(r.primary, r.background)}:1. WCAG AA needs 3:1.`,
    );
  if (contrast(r.onPrimary, r.primary) < 4.5)
    out.push(
      `Button text has contrast ${contrast(r.onPrimary, r.primary)}:1. WCAG AA needs 4.5:1.`,
    );
  return out;
}

/**
 * Careers page data (the Puck JSON) and its sanitiser. Browser safe: the editor, the public renderer and the server all use it.
 * Only the blocks listed in BLOCK_TYPES exist; every prop is cut to a known shape, so stored JSON can never carry a script, an
 * unknown block, a javascript: link or a runaway size.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { safeHref, stripControl } from "./careers";

/** Block props are plain JSON; `any` keeps them serialisable for server functions. */
export type Props = Record<string, any>;

export interface PageBlock {
  type: string;
  props: Props;
}
export interface PageData {
  root: { props: Props };
  content: PageBlock[];
  zones?: Props;
}

type PropKind = "text" | "long" | "url" | "img" | "num" | "bool" | "youtube" | "list";
interface PropSpec {
  kind: PropKind;
  max?: number;
  of?: Record<string, PropSpec>; // list item shape
  maxItems?: number;
}
const t = (max = 120): PropSpec => ({ kind: "text", max });
const long = (max = 1500): PropSpec => ({ kind: "long", max });

export const BLOCK_SPECS: Record<string, Record<string, PropSpec>> = {
  Hero: {
    title: t(140),
    subtitle: long(400),
    ctaLabel: t(40),
    ctaHref: { kind: "url" },
    image: { kind: "img" },
    alt: t(160),
  },
  Text: { heading: t(120), body: long(4000) },
  Perks: {
    heading: t(120),
    items: { kind: "list", maxItems: 12, of: { title: t(60), text: long(240) } },
  },
  Values: {
    heading: t(120),
    items: { kind: "list", maxItems: 8, of: { title: t(60), text: long(300) } },
  },
  TeamStories: {
    heading: t(120),
    items: {
      kind: "list",
      maxItems: 8,
      of: { name: t(80), role: t(80), quote: long(500), photo: { kind: "img" } },
    },
  },
  Video: { heading: t(120), youtubeId: { kind: "youtube" }, caption: t(200) },
  Stats: { items: { kind: "list", maxItems: 6, of: { value: t(20), label: t(60) } } },
  Faq: {
    heading: t(120),
    items: { kind: "list", maxItems: 12, of: { question: t(200), answer: long(800) } },
  },
  JobList: { heading: t(120), limit: { kind: "num" }, showFilters: { kind: "bool" } },
  Cta: { heading: t(120), text: long(300), label: t(40), href: { kind: "url" } },
};
export const BLOCK_TYPES = Object.keys(BLOCK_SPECS);
export const MAX_BLOCKS = 40;

const cut = (v: unknown, max: number) =>
  typeof v === "string" ? stripControl(v).slice(0, max) : "";

/** https image URL or a site path; anything else (data:, javascript:, protocol-relative) becomes empty. */
export const safeImg = (u: unknown) =>
  typeof u === "string" &&
  /^(https:\/\/[^\s<>"']+|\/[A-Za-z0-9._~/-]+)$/.test(u.trim()) &&
  !u.startsWith("//")
    ? u.trim().slice(0, 500)
    : "";
export const safeLink = (u: unknown) => {
  if (typeof u !== "string") return "";
  const v = u.trim();
  if (/^\/(?!\/)[A-Za-z0-9._~/?#&=%-]*$/.test(v)) return v.slice(0, 500);
  if (/^#[A-Za-z0-9_-]{1,60}$/.test(v)) return v;
  return safeHref(v)?.slice(0, 500) ?? "";
};
export const safeYoutube = (v: unknown) =>
  typeof v === "string" && /^[A-Za-z0-9_-]{11}$/.test(v.trim()) ? v.trim() : "";

function clean(spec: PropSpec, v: unknown): unknown {
  switch (spec.kind) {
    case "text":
    case "long":
      return cut(v, spec.max ?? 200);
    case "url":
      return safeLink(v);
    case "img":
      return safeImg(v);
    case "youtube":
      return safeYoutube(v);
    case "num":
      return Math.max(0, Math.min(100, Math.floor(Number(v) || 0)));
    case "bool":
      return v === true;
    case "list":
      return (Array.isArray(v) ? v : [])
        .slice(0, spec.maxItems ?? 10)
        .map((item) =>
          Object.fromEntries(
            Object.entries(spec.of ?? {}).map(([k, s]) => [
              k,
              clean(s, (item as Record<string, unknown>)?.[k]),
            ]),
          ),
        );
  }
}

export function sanitizePageData(input: unknown): PageData {
  const raw = (input && typeof input === "object" ? input : {}) as {
    content?: unknown;
    root?: unknown;
  };
  const content: PageBlock[] = [];
  for (const b of (Array.isArray(raw.content) ? raw.content : []).slice(0, MAX_BLOCKS)) {
    const type = (b as { type?: unknown })?.type;
    if (typeof type !== "string" || !BLOCK_SPECS[type]) continue;
    const props = ((b as { props?: unknown }).props ?? {}) as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, spec] of Object.entries(BLOCK_SPECS[type])) out[k] = clean(spec, props[k]);
    // Puck needs a stable id for every block
    out.id =
      typeof props.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(props.id)
        ? props.id
        : `${type}-${content.length + 1}`;
    content.push({ type, props: out });
  }
  const rootProps = ((raw.root as { props?: Record<string, unknown> })?.props ?? {}) as Record<
    string,
    unknown
  >;
  return { root: { props: { title: cut(rootProps.title, 120) } }, content, zones: {} };
}

export const DEFAULT_PAGE: PageData = sanitizePageData({
  root: { props: { title: "Careers" } },
  content: [
    {
      type: "Hero",
      props: {
        title: "Build things people remember",
        subtitle: "We make events and experiences happen. Join a small team that ships a lot.",
        ctaLabel: "See open roles",
        ctaHref: "#jobs",
      },
    },
    {
      type: "Values",
      props: {
        heading: "How we work",
        items: [
          { title: "Own it", text: "You get a real problem and the room to solve it." },
          { title: "Be kind, be direct", text: "Say what you think and look after each other." },
          {
            title: "Keep learning",
            text: "Every month you should know more than the month before.",
          },
        ],
      },
    },
    {
      type: "Perks",
      props: {
        heading: "Perks",
        items: [
          { title: "Flexible hours", text: "Do your best work when it suits you." },
          { title: "Learning budget", text: "Courses, books and conferences are on us." },
          { title: "Health cover", text: "Cover for you from your first day." },
        ],
      },
    },
    { type: "JobList", props: { heading: "Open roles", limit: 50, showFilters: true } },
  ],
});

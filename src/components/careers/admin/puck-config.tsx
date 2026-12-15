/* eslint-disable @typescript-eslint/no-explicit-any */
/** Puck configuration for the careers home page: the editable fields of each block. Rendering is shared with the public site. */
import type { Config } from "@puckeditor/core";
import type { ReactNode } from "react";
import { BLOCK_SPECS } from "@/lib/careers-page";
import { RENDER } from "../PageRender";

const text = (label: string) => ({ type: "text" as const, label });
const area = (label: string) => ({ type: "textarea" as const, label });
const link = (label: string) => ({
  type: "text" as const,
  label: `${label} (a page address, https link or #jobs)`,
});

const FIELDS: Record<string, Record<string, any>> = {
  Hero: {
    title: text("Headline"),
    subtitle: area("Short line under it"),
    ctaLabel: text("Button text"),
    ctaHref: link("Button link"),
    image: text("Picture address (https)"),
    alt: text("Picture description for screen readers"),
  },
  Text: { heading: text("Heading"), body: area("Text (leave a blank line between paragraphs)") },
  Perks: {
    heading: text("Heading"),
    items: {
      type: "array",
      label: "Perks",
      getItemSummary: (i: any) => i.title || "Perk",
      defaultItemProps: { title: "New perk", text: "" },
      arrayFields: { title: text("Title"), text: area("Text") },
    },
  },
  Values: {
    heading: text("Heading"),
    items: {
      type: "array",
      label: "Values",
      getItemSummary: (i: any) => i.title || "Value",
      defaultItemProps: { title: "New value", text: "" },
      arrayFields: { title: text("Title"), text: area("Text") },
    },
  },
  TeamStories: {
    heading: text("Heading"),
    items: {
      type: "array",
      label: "People",
      getItemSummary: (i: any) => i.name || "Person",
      defaultItemProps: { name: "Name", role: "Role", quote: "", photo: "" },
      arrayFields: {
        name: text("Name"),
        role: text("Role"),
        quote: area("What they say"),
        photo: text("Photo address (https)"),
      },
    },
  },
  Video: {
    heading: text("Heading"),
    youtubeId: text("YouTube video id (11 characters)"),
    caption: text("Caption"),
  },
  Stats: {
    items: {
      type: "array",
      label: "Numbers",
      getItemSummary: (i: any) => i.value || "Number",
      defaultItemProps: { value: "50+", label: "people" },
      arrayFields: { value: text("Number"), label: text("What it counts") },
    },
  },
  Faq: {
    heading: text("Heading"),
    items: {
      type: "array",
      label: "Questions",
      getItemSummary: (i: any) => i.question || "Question",
      defaultItemProps: { question: "A question", answer: "" },
      arrayFields: { question: text("Question"), answer: area("Answer") },
    },
  },
  JobList: {
    heading: text("Heading"),
    limit: { type: "number" as const, label: "Most jobs to show (0 for all)", min: 0, max: 100 },
    showFilters: {
      type: "radio" as const,
      label: "Search and filters",
      options: [
        { label: "Show", value: true },
        { label: "Hide", value: false },
      ],
    },
  },
  Cta: {
    heading: text("Heading"),
    text: area("Text"),
    label: text("Button text"),
    href: link("Button link"),
  },
};
const DEFAULTS: Record<string, Record<string, any>> = {
  Hero: {
    title: "A headline",
    subtitle: "",
    ctaLabel: "See open roles",
    ctaHref: "#jobs",
    image: "",
    alt: "",
  },
  Text: { heading: "About us", body: "" },
  Perks: { heading: "Perks", items: [{ title: "A perk", text: "" }] },
  Values: { heading: "How we work", items: [{ title: "A value", text: "" }] },
  TeamStories: {
    heading: "Meet the team",
    items: [{ name: "Name", role: "Role", quote: "", photo: "" }],
  },
  Video: { heading: "", youtubeId: "", caption: "" },
  Stats: { items: [{ value: "50+", label: "people" }] },
  Faq: { heading: "Questions", items: [{ question: "A question", answer: "" }] },
  JobList: { heading: "Open roles", limit: 50, showFilters: true },
  Cta: { heading: "Not seeing your role?", text: "", label: "Write to us", href: "" },
};

export const puckConfig: Config = {
  root: {
    render: ({ children }: { children: ReactNode }) => (
      <div
        className="cs-root"
        style={{ ["--c-accent" as string]: "#001f31", ["--c-on-accent" as string]: "#ffffff" }}
      >
        {children}
      </div>
    ),
  } as any,
  components: Object.fromEntries(
    Object.keys(BLOCK_SPECS).map((type) => [
      type,
      {
        fields: FIELDS[type],
        defaultProps: DEFAULTS[type],
        render: (props: any) => <>{RENDER[type](props, {})}</>,
      },
    ]),
  ) as Config["components"],
};

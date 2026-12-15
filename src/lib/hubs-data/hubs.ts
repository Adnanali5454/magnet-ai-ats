import {
  BarChart3,
  Briefcase,
  CalendarClock,
  CircleHelp,
  FileSignature,
  Home,
  MessageSquare,
  Settings,
  Share2,
  Users,
} from "lucide-react";
import type { HubDef } from "./types";

/** The hubs, in sidebar order. Today is the pinned "Needs me" row; Setup and Help sit in the sidebar footer. */
export const HUBS: readonly HubDef[] = [
  {
    id: "today",
    label: "Needs me",
    icon: Home,
    purpose:
      "What needs you today: tasks, scorecards, approvals and the people waiting for a first look.",
    sections: ["Today"],
  },
  {
    id: "hiring",
    label: "Hiring",
    icon: Briefcase,
    purpose:
      "Open a role, get it approved, post it and move people through the steps until it is filled.",
    sections: ["Roles", "Pipeline"],
  },
  {
    id: "talent",
    label: "Talent",
    icon: Users,
    purpose:
      "Everyone who ever applied: find them, read their resumes, keep the good ones close and shortlist fairly.",
    sections: ["People", "Bring people in", "Screening and shortlists"],
  },
  {
    id: "interviews",
    label: "Interviews and tests",
    icon: CalendarClock,
    purpose:
      "Book interviews, collect scorecards, run walk-in drives and send tests. A person reads every result.",
    sections: ["Interviews", "Tests", "Records"],
  },
  {
    id: "offers",
    label: "Offers and onboarding",
    icon: FileSignature,
    purpose:
      "Build an offer, get approval, send it to sign, check documents and hand the new joiner to HRIS.",
    sections: ["Offers", "Before day one"],
  },
  {
    id: "sources",
    label: "Sources and forms",
    icon: Share2,
    purpose:
      "The ways candidates find you: careers site, tracked links, forms, lead capture and job distribution.",
    sections: ["Your public pages", "Forms and leads", "Referrals and distribution"],
  },
  {
    id: "messages",
    label: "Messages and automation",
    short: "Messages",
    icon: MessageSquare,
    purpose:
      "Talk to candidates on email, WhatsApp and SMS, and let workflows and webhooks do the repeat work.",
    sections: ["Conversations", "Automation"],
  },
  {
    id: "insights",
    label: "Insights",
    icon: BarChart3,
    purpose:
      "Speed, quality and cost of hiring, plain answers from Ask Magnet and what the AI is costing.",
    sections: ["Reports", "Ask"],
  },
  {
    id: "setup",
    label: "Setup",
    icon: Settings,
    purpose:
      "Connect Magnet to the tools you use, set who can sign in and what each role may do, and tune the defaults.",
    sections: ["Connections", "Access", "Workspace"],
    footer: true,
  },
  {
    id: "help",
    label: "Help",
    icon: CircleHelp,
    purpose:
      "Step by step guides for everything Magnet does, keyboard shortcuts and where to ask for help.",
    sections: ["Guides"],
    footer: true,
  },
];

export const HUB_ORDER = HUBS.map((h) => h.id);

/* eslint-disable @typescript-eslint/no-explicit-any */
import { Badge } from "@/components/ui/badge";

export type ChannelSummary = {
  channel: string;
  label: string;
  enabled: boolean;
  status: "ok" | "warning" | "error" | "off" | "not_set_up";
  message: string;
  last_event_at: string | null;
  last_success_at: string | null;
  last_error: string | null;
  counts_24h: Record<string, number>;
};
export type EventRow = {
  id: string;
  channel: string;
  kind: string;
  status: string;
  attempts: number;
  next_attempt_at: string | null;
  last_error: string | null;
  received_at: string;
  processed_at: string | null;
  candidate_id: string | null;
  result: { application_id: string | null; reason: string | null; note: string | null };
};

const CHIP: Record<string, ["default" | "muted" | "pole" | "success" | "warning", string]> = {
  ok: ["success", "Working"],
  warning: ["warning", "Needs a look"],
  error: ["pole", "Broken"],
  off: ["muted", "Off"],
  not_set_up: ["muted", "Not set up"],
  done: ["success", "Saved"],
  duplicate: ["muted", "Already known"],
  skipped: ["muted", "Skipped"],
  received: ["default", "Waiting"],
  processing: ["default", "Working"],
  failed: ["warning", "Will retry"],
  dead: ["pole", "Needs a person"],
  draft: ["warning", "Waiting for you"],
  sent: ["success", "Sent"],
  approved: ["success", "Approved"],
  discarded: ["muted", "Discarded"],
};
export function StatusChip({ status }: { status: string }) {
  const [v, label] = CHIP[status] ?? ["muted", status];
  return <Badge variant={v}>{label}</Badge>;
}

export const ago = (iso: string | null | undefined) => {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
};
export const ms = (v: number | null | undefined) =>
  v == null ? "n/a" : v < 1000 ? `${v} ms` : `${(v / 1000).toFixed(1)} s`;
export const CHANNEL_ICON_HINT: Record<string, string> = {
  mailbox: "Mail sent to jobs@ and the per-job addresses",
  meta: "Facebook and Instagram lead forms",
  linkedin: "Page posts, comments, paste",
  whatsapp: "CVs sent to the careers number",
  paste: "Profiles pasted by a recruiter",
  sheets: "Google Sheets and Excel Online",
};
export type Any = any;

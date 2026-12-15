import {
  Blocks,
  Calendar,
  Facebook,
  FileSpreadsheet,
  GraduationCap,
  Hash,
  Link2,
  Linkedin,
  Mail,
  Megaphone,
  MessageCircle,
  MessagesSquare,
  Plug,
  PlugZap,
  Send,
  Share2,
  Smartphone,
  Table,
  Terminal,
  Webhook,
  Workflow,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";

export type Status = "ok" | "warning" | "error" | "off" | "not_set_up";

export interface ConnectorView {
  id: string;
  name: string;
  group: string;
  description: string;
  icon: string;
  availability: "live" | "planned" | "waiting";
  availabilityNote: string | null;
  endpointsVerified: boolean;
  docsUrl: string | null;
  status: Status;
  enabled: boolean;
  mode: "native" | "via_hris";
  modes: ("native" | "via_hris")[];
  account: string | null;
  lastCheckedAt: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  hasActions: boolean;
  hasChannels: string[];
}

const ICONS: Record<string, LucideIcon> = {
  "link-2": Link2,
  mail: Mail,
  calendar: Calendar,
  "message-circle": MessageCircle,
  smartphone: Smartphone,
  zap: Zap,
  "messages-square": MessagesSquare,
  hash: Hash,
  send: Send,
  megaphone: Megaphone,
  facebook: Facebook,
  linkedin: Linkedin,
  blocks: Blocks,
  workflow: Workflow,
  "plug-zap": PlugZap,
  "file-spreadsheet": FileSpreadsheet,
  table: Table,
  "graduation-cap": GraduationCap,
  "share-2": Share2,
  webhook: Webhook,
  terminal: Terminal,
};
export const iconFor = (name: string): LucideIcon => ICONS[name] ?? Plug;

const CHIP: Record<Status, { label: string; variant: "success" | "pole" | "warning" | "muted" }> = {
  ok: { label: "Connected", variant: "success" },
  warning: { label: "Needs attention", variant: "warning" },
  error: { label: "Needs attention", variant: "pole" },
  off: { label: "Off", variant: "muted" },
  not_set_up: { label: "Not set up", variant: "muted" },
};
export function StatusChip({ status }: { status: Status }) {
  const c = CHIP[status];
  return <Badge variant={c.variant}>{c.label}</Badge>;
}

export function timeAgo(iso: string | null): string {
  if (!iso) return "never";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

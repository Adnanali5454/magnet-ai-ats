import { Mail, MessageCircle, Smartphone } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { CHANNEL_LABEL, STATUS_TEXT, STATUS_TONE } from "@/lib/comms";

export function ChannelIcon({ channel, className }: { channel: string; className?: string }) {
  const I = channel === "email" ? Mail : channel === "sms" ? Smartphone : MessageCircle;
  return (
    <I
      className={className ?? "size-4"}
      aria-label={CHANNEL_LABEL[channel] ?? channel}
      role="img"
    />
  );
}

export function StatusBadge({ status, code }: { status: string; code?: string | null }) {
  return (
    <Badge
      variant={STATUS_TONE[status] ?? "muted"}
      title={code ? `Provider code ${code}` : undefined}
    >
      {STATUS_TEXT[status] ?? status}
      {code && (status === "failed" || status === "dead") ? ` (${code})` : ""}
    </Badge>
  );
}

/** A small tab bar used by the hub screens. */
export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: [T, string][];
  value: T;
  onChange: (t: T) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="Messaging sections"
      className="mb-4 flex flex-wrap gap-1 border-b"
    >
      {tabs.map(([k, label]) => (
        <button
          key={k}
          role="tab"
          aria-selected={value === k}
          onClick={() => onChange(k)}
          className={`-mb-px border-b-2 px-3 py-2 text-sm font-semibold ${value === k ? "border-primary text-primary-text" : "border-transparent text-muted-foreground hover:text-foreground"}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

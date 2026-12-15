import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { STATUS_LABELS, type InterviewStatus } from "@/lib/interviews";

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: readonly (readonly [T, string])[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="mb-4 flex gap-1 overflow-x-auto">
      {tabs.map(([k, l]) => (
        <button
          key={k}
          role="tab"
          aria-selected={value === k}
          data-testid={`tab-${k}`}
          onClick={() => onChange(k)}
          className={cn(
            "whitespace-nowrap rounded-full px-4 py-1.5 text-sm font-semibold",
            value === k
              ? "bg-accent text-primary-text"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

const VARIANT: Record<string, "default" | "muted" | "pole" | "success" | "warning"> = {
  requested: "warning",
  scheduled: "default",
  completed: "success",
  cancelled: "muted",
  no_show: "pole",
};
export function StatusBadge({ status }: { status: string }) {
  return (
    <Badge variant={VARIANT[status] ?? "muted"}>
      {STATUS_LABELS[status as InterviewStatus] ?? status}
    </Badge>
  );
}

export const IST = "Asia/Kolkata";
export const fmtTime = (iso: string | null | undefined, tz = IST) =>
  iso
    ? new Intl.DateTimeFormat("en-IN", {
        timeZone: tz,
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "numeric",
        minute: "2-digit",
      }).format(new Date(iso))
    : "Not booked yet";
export const fmtClock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

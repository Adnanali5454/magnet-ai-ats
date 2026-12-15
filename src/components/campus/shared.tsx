import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";

export function TabBar<T extends string>({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: [T, string][];
  value: T;
  onChange: (t: T) => void;
  label: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="mb-4 flex flex-wrap gap-1 border-b">
      {tabs.map(([k, text]) => (
        <button
          key={k}
          role="tab"
          aria-selected={value === k}
          onClick={() => onChange(k)}
          className={`-mb-px border-b-2 px-3 py-2 text-sm font-semibold ${value === k ? "border-primary text-primary-text" : "border-transparent text-muted-foreground hover:text-foreground"}`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="surface-card p-3">
      <div className="text-xs font-semibold text-muted-foreground">{label}</div>
      <div className="font-display text-2xl font-semibold">{value}</div>
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

const TONE: Record<string, "default" | "muted" | "pole" | "success" | "warning"> = {
  registered: "default",
  late: "warning",
  invited: "default",
  tested: "default",
  no_show: "pole",
  shortlisted: "success",
  waitlisted: "warning",
  not_selected: "muted",
  offered: "success",
  withdrawn: "muted",
};
export const STATUS_TEXT: Record<string, string> = {
  registered: "Registered",
  late: "Late, waiting",
  invited: "Test invite sent",
  tested: "Test done",
  no_show: "Did not attend",
  shortlisted: "Shortlisted",
  waitlisted: "Waitlisted",
  not_selected: "Not selected",
  offered: "Offer in progress",
  withdrawn: "Withdrawn",
};
export function StudentBadge({ status }: { status: string }) {
  return <Badge variant={TONE[status] ?? "muted"}>{STATUS_TEXT[status] ?? status}</Badge>;
}

export const DRIVE_STATUS_TEXT: Record<string, string> = {
  draft: "Draft",
  registration_open: "Registration open",
  testing: "Testing",
  results: "Results",
  closed: "Closed",
};

/** Public pages: a plain column with the product name on top. */
export function PublicShell({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-3xl flex-col px-4 py-8">
      <p className="text-sm font-semibold text-primary-text">Magnet</p>
      {children}
    </main>
  );
}

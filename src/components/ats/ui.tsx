import type { ReactNode, SelectHTMLAttributes } from "react";
import { Badge } from "@/components/ui/badge";
import { initials } from "@/lib/session";
import { cn } from "@/lib/utils";

export const fieldCls =
  "h-10 w-full rounded-lg border border-input bg-card px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function Select({ className, ...p }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(fieldCls, "pr-8", className)} {...p} />;
}
export function Field({
  label,
  hint,
  children,
  className,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={cn("block text-sm", className)}>
      <span className="mb-1 block font-semibold">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}
export function Avatar({ name, className }: { name: string; className?: string }) {
  return (
    <span
      className={cn(
        "grid size-9 shrink-0 place-items-center rounded-full bg-accent text-xs font-bold text-primary-text",
        className,
      )}
      aria-hidden="true"
    >
      {initials(name)}
    </span>
  );
}
export function ScoreChip({ score }: { score: number | null | undefined }) {
  if (score == null) return <span className="text-xs text-muted-foreground">No score</span>;
  const v = score >= 70 ? "success" : score >= 40 ? "warning" : "muted";
  return <Badge variant={v}>{Math.round(score)}</Badge>;
}
export function SlaDot({ state }: { state: string }) {
  if (state === "none" || state === "ok") return null;
  return (
    <span
      className={cn(
        "inline-block size-2 rounded-full",
        state === "overdue" ? "bg-pole" : "bg-warning",
      )}
      title={state === "overdue" ? "Past the stage time limit" : "Time limit is close"}
    />
  );
}
export function daysSince(iso: string | null | undefined): number {
  if (!iso) return 0;
  return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000));
}
export const when = (iso: string | null | undefined) =>
  iso
    ? new Date(iso).toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "";
export const dateOnly = (iso: string | null | undefined) =>
  iso
    ? new Date(iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium" })
    : "";
export const months = (m: number | null | undefined) =>
  m == null ? "" : m < 12 ? `${m} mo` : `${(m / 12).toFixed(m % 12 === 0 ? 0 : 1)} yr`;
export const money = (n: number | null | undefined, cur = "INR") =>
  n == null
    ? ""
    : new Intl.NumberFormat("en-IN", {
        style: "currency",
        currency: cur,
        maximumFractionDigits: 0,
      }).format(n);
const STATUS_VARIANT: Record<string, "default" | "muted" | "pole" | "success" | "warning"> = {
  open: "success",
  approved: "success",
  hired: "success",
  draft: "muted",
  on_hold: "warning",
  pending_approval: "warning",
  closed: "muted",
  archived: "muted",
  rejected: "pole",
  withdrawn: "pole",
  cancelled: "muted",
  active: "default",
};
export const statusVariant = (s: string) => STATUS_VARIANT[s] ?? "muted";

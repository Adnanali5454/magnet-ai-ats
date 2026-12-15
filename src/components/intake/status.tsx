import { Badge } from "@/components/ui/badge";

export const STATUS_LABEL: Record<string, string> = {
  queued: "Waiting",
  scanning: "Checking",
  parsing: "Reading",
  extracting: "Understanding",
  processed: "Parsed",
  needs_review: "Needs review",
  duplicate: "Duplicate",
  failed: "Failed",
  blocked: "Blocked",
};
const VARIANT: Record<string, "default" | "muted" | "pole" | "success" | "warning"> = {
  queued: "muted",
  scanning: "default",
  parsing: "default",
  extracting: "default",
  processed: "success",
  needs_review: "warning",
  duplicate: "muted",
  failed: "pole",
  blocked: "pole",
};
export function StatusBadge({ status }: { status: string }) {
  return <Badge variant={VARIANT[status] ?? "muted"}>{STATUS_LABEL[status] ?? status}</Badge>;
}
export const pct = (n: number | null | undefined) => (n == null ? "-" : `${Math.round(n * 100)}%`);
export function ConfidenceChip({ value }: { value: number }) {
  return (
    <Badge
      variant={
        value >= 0.85 ? "success" : value >= 0.7 ? "muted" : value >= 0.5 ? "warning" : "pole"
      }
    >
      {pct(value)}
    </Badge>
  );
}
export const bytesText = (n: number | null | undefined) =>
  n == null
    ? ""
    : n > 1048576
      ? `${(n / 1048576).toFixed(1)} MB`
      : `${Math.max(1, Math.round(n / 1024))} KB`;

export function SoftEmpty({ title, text }: { title: string; text: string }) {
  return (
    <div className="rounded-xl border border-dashed border-input bg-accent/20 px-4 py-8 text-center">
      <p className="font-semibold">{title}</p>
      <p className="mt-1 text-sm text-muted-foreground">{text}</p>
    </div>
  );
}

import { useSyncExternalStore } from "react";
import { CheckCircle2, TriangleAlert, X } from "lucide-react";
import { cn } from "@/lib/utils";

interface Toast {
  id: number;
  kind: "ok" | "error";
  text: string;
}
let items: Toast[] = [];
let next = 1;
const subs = new Set<() => void>();
const emit = () => subs.forEach((s) => s());

export function toast(text: string, kind: Toast["kind"] = "ok") {
  const id = next++;
  items = [...items, { id, kind, text }].slice(-4);
  emit();
  setTimeout(() => dismiss(id), kind === "error" ? 8000 : 3500);
}
export const toastError = (e: unknown) => {
  const issues = (e as { details?: { path?: (string | number)[]; message?: string }[] })?.details;
  const first = Array.isArray(issues) ? issues[0] : undefined;
  const more = first
    ? ` (${[first.path?.join("."), first.message].filter(Boolean).join(": ")})`
    : "";
  toast(e instanceof Error ? `${e.message}${more}` : "Something went wrong", "error");
};
function dismiss(id: number) {
  items = items.filter((t) => t.id !== id);
  emit();
}

export function Toaster() {
  const list = useSyncExternalStore(
    (cb) => (subs.add(cb), () => subs.delete(cb)),
    () => items,
    () => items,
  );
  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-20 z-[60] lg:bottom-4 flex flex-col items-center gap-2 px-4"
      aria-live="polite"
    >
      {list.map((t) => (
        <div
          key={t.id}
          role={t.kind === "error" ? "alert" : "status"}
          className={cn(
            "pointer-events-auto flex max-w-md items-start gap-2 rounded-xl border bg-card px-4 py-3 text-sm shadow-lg",
            t.kind === "error" ? "border-pole/40" : "border-border",
          )}
        >
          {t.kind === "error" ? (
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-pole-text" />
          ) : (
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success-text" />
          )}
          <span>{t.text}</span>
          <button
            className="ml-2 text-muted-foreground"
            aria-label="Dismiss"
            onClick={() => dismiss(t.id)}
          >
            <X className="size-4" />
          </button>
        </div>
      ))}
    </div>
  );
}

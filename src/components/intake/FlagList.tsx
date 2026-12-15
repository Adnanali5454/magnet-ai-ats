import { useMutation } from "@tanstack/react-query";
import { ShieldAlert } from "lucide-react";
import { toast, toastError } from "@/components/ats/toast";
import { when } from "@/components/ats/ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { app } from "@/lib/app-api";
import type { Flag } from "@/lib/intake-types";

const CHANNEL: Record<string, string> = {
  text: "visible text",
  white_on_white: "white text on a white page",
  tiny_text: "text under 4 pt",
  off_page: "text outside the page",
  not_rendered: "text that is not drawn on the page",
  docx_hidden: "hidden text in the Word file",
  docx_field: "a hidden field in the Word file",
  docx_comment: "a comment in the Word file",
  docx_deleted: "deleted text kept in the Word file",
  html_hidden: "hidden text in the web page",
  metadata: "document properties",
  base64: "an encoded (base64) message",
  hex: "an encoded (hex) message",
  rot13: "a scrambled message",
  unicode_tags: "invisible characters",
  zero_width: "invisible characters",
  cover_note: "the cover note",
  alt_text: "picture description",
};
const where = (c: string) =>
  CHANNEL[c] ??
  (c.startsWith("answer:")
    ? `form answer ${c.slice(7)}`
    : c.startsWith("column:")
      ? `spreadsheet column ${c.slice(7)}`
      : c);

/** The visible "Manipulation attempt" flag: the exact text, where it hid, and the recruiter's decision. A flag never changes a score. */
export function FlagList({
  flags,
  onChanged,
  canDecide = true,
}: {
  flags: Flag[];
  onChanged: () => void;
  canDecide?: boolean;
}) {
  const decide = useMutation({
    mutationFn: (v: { id: string; status: "dismissed" | "confirmed" }) =>
      app(`/flags/${v.id}/decide`, { method: "POST", body: { status: v.status } }),
    onSuccess: () => {
      toast("Decision saved");
      onChanged();
    },
    onError: toastError,
  });
  const open = flags.filter((f) => f.status === "open");
  return (
    <section
      className="rounded-2xl border border-pole/40 bg-pole/5 p-4"
      aria-label="Manipulation attempt"
    >
      <h3 className="flex items-center gap-2 font-display text-base font-bold text-pole-text">
        <ShieldAlert className="size-5" /> Manipulation attempt{flags.length > 1 ? "s" : ""}
        {open.length === 0 && <Badge variant="muted">Decided</Badge>}
      </h3>
      <p className="mt-1 text-sm text-muted-foreground">
        This file contains text that tries to steer the AI or that a person cannot see on the page.
        The AI ignored it and no score was changed. You decide what it means.
      </p>
      <ul className="mt-3 space-y-3">
        {flags.map((f) => (
          <li key={f.id} className="rounded-xl bg-card p-3 text-sm shadow-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={f.severity === "high" ? "pole" : "warning"}>
                {f.severity === "high" ? "Instruction found" : "Hidden text"}
              </Badge>
              <span className="text-xs text-muted-foreground">
                in {where(f.channel)}
                {f.page ? `, page ${f.page}` : ""} · {when(f.created_at)}
              </span>
              {f.status !== "open" && (
                <Badge variant="muted">
                  {f.status === "dismissed" ? "Dismissed as a false alarm" : "Confirmed"}
                </Badge>
              )}
            </div>
            <blockquote className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted/60 p-2 font-mono text-xs">
              {f.excerpt}
            </blockquote>
            {canDecide && f.status === "open" && (
              <div className="mt-2 flex gap-2">
                <Button
                  size="sm"
                  variant="pole"
                  onClick={() => decide.mutate({ id: f.id, status: "confirmed" })}
                  disabled={decide.isPending}
                >
                  Confirm manipulation
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => decide.mutate({ id: f.id, status: "dismissed" })}
                  disabled={decide.isPending}
                >
                  False alarm
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

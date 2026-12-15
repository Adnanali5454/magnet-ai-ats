import { Link } from "@tanstack/react-router";
import { ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import { Avatar, months } from "@/components/ats/ui";
import { Badge } from "@/components/ui/badge";
import type { SearchHit } from "@/lib/search-types";
import { cn } from "@/lib/utils";

/** One search or rediscovery result: who, where they worked, why they matched, and (for staff) whether they agreed to be considered for future jobs. */
export function ResultRow({
  hit,
  active,
  left,
  right,
  onFocus,
  id,
}: {
  hit: SearchHit;
  active?: boolean;
  left?: ReactNode;
  right?: ReactNode;
  onFocus?: () => void;
  id?: string;
}) {
  const subtitle = [hit.current_title, hit.current_company].filter(Boolean).join(" at ");
  return (
    <li
      id={id}
      onMouseEnter={onFocus}
      className={cn(
        "surface-card flex items-start gap-3 p-3.5 transition-shadow sm:p-4",
        active && "ring-2 ring-ring",
      )}
      data-testid="result-row"
    >
      {left}
      <Avatar name={hit.full_name} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            to="/candidates/$candidateId"
            params={{ candidateId: hit.id }}
            className="font-semibold hover:underline focus-visible:underline"
          >
            {hit.full_name}
          </Link>
          <Badge
            variant={hit.relevance >= 60 ? "success" : hit.relevance >= 30 ? "default" : "muted"}
          >
            {hit.relevance}% match
          </Badge>
          {hit.future_jobs_consent && (
            <Badge variant="muted" title="Agreed to be considered for future jobs">
              <ShieldCheck className="mr-1 size-3" aria-hidden="true" /> Open to future jobs
            </Badge>
          )}
        </div>
        <p className="truncate text-sm text-muted-foreground">
          {subtitle || hit.headline || "No role yet"}
          {hit.city ? ` · ${hit.city}` : ""}
          {hit.total_experience_months != null ? ` · ${months(hit.total_experience_months)}` : ""}
          {hit.notice_period_days != null ? ` · ${hit.notice_period_days} day notice` : ""}
        </p>
        {hit.reasons.length > 0 && (
          <ul className="mt-1.5 space-y-0.5 text-sm" aria-label="Why this person matched">
            {hit.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        )}
        {hit.skills.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {hit.skills.slice(0, 8).map((s) => (
              <Badge
                key={s}
                variant={
                  hit.matched_skills.some((m) => m.toLowerCase() === s.toLowerCase())
                    ? "success"
                    : "muted"
                }
              >
                {s}
              </Badge>
            ))}
          </div>
        )}
      </div>
      {right}
    </li>
  );
}

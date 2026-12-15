import type { LucideIcon } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import type { ReactNode } from "react";
import { featureById } from "@/lib/hubs";
import { cn } from "@/lib/utils";

/** An empty state that teaches: what goes here, what you will be able to do, and the next step. */
export function EmptyState({
  icon: Icon,
  title,
  description,
  bullets,
  badge,
  action,
  feature,
  className,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  bullets?: string[];
  badge?: ReactNode;
  action?: ReactNode;
  /** A feature id: the empty state then teaches step 1 of that feature's journey and links to the full guide. */
  feature?: string;
  className?: string;
}) {
  const firstStep = feature ? featureById(feature)?.journey[0] : undefined;
  return (
    <section
      className={cn(
        "surface-card mx-auto flex max-w-2xl flex-col items-center px-6 py-10 text-center sm:px-10 sm:py-14",
        className,
      )}
    >
      <div className="mb-4 grid size-14 place-items-center rounded-2xl bg-accent text-primary-text">
        <Icon className="size-7" aria-hidden="true" />
      </div>
      {badge && <div className="mb-3">{badge}</div>}
      <h2 className="text-xl sm:text-2xl">{title}</h2>
      <p className="mt-2 max-w-md text-sm text-muted-foreground">{description}</p>
      {bullets && bullets.length > 0 && (
        <ul className="mt-6 w-full max-w-md space-y-2 text-left text-sm">
          {bullets.map((b) => (
            <li key={b} className="flex gap-3 rounded-xl bg-muted/60 px-4 py-2.5">
              <span
                className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary"
                aria-hidden="true"
              />
              <span>{b}</span>
            </li>
          ))}
        </ul>
      )}
      {action && <div className="mt-6 flex flex-wrap justify-center gap-2">{action}</div>}
      {firstStep && (
        <div
          className="mt-6 w-full max-w-md rounded-xl border border-dashed p-3 text-left text-sm"
          data-testid="empty-first-step"
        >
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            First step
          </p>
          <p className="mt-1 font-semibold">{firstStep.title}</p>
          <p className="text-muted-foreground">{firstStep.what}</p>
          <Link
            to="/feature/$id"
            params={{ id: feature! }}
            className="mt-2 inline-flex items-center gap-1 text-xs font-bold text-primary-text hover:underline"
          >
            See the whole guide <ArrowRight className="size-3" aria-hidden="true" />
          </Link>
        </div>
      )}
    </section>
  );
}

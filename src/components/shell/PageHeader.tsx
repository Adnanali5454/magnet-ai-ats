import { Link, useRouter, useRouterState } from "@tanstack/react-router";
import { ArrowLeft, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { findFeature, hubById } from "@/lib/hubs";

export interface Crumb {
  label: string;
  to?: string;
}

/**
 * Same pattern on every page: breadcrumbs and a Back button on the first row, then the title, one plain line saying what the page
 * is, and the primary action on the right. Back uses browser history and falls back to Home.
 */
function defaultCrumbs(pathname: string, title: string): Crumb[] {
  const f = findFeature(pathname);
  const hub = f && f.hub !== "today" && !f.hubPage ? hubById(f.hub) : undefined;
  return [
    { label: "Home", to: "/" },
    ...(hub ? [{ label: hub.label, to: `/hub/${hub.id}` }] : []),
    { label: f?.label ?? title },
  ];
}

export function PageHeader({
  title,
  description,
  crumbs,
  actions,
}: {
  title: string;
  description?: string;
  crumbs?: Crumb[];
  actions?: ReactNode;
}) {
  const router = useRouter();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const isHome = pathname === "/";
  const trail: Crumb[] = crumbs ?? (isHome ? [{ label: "Home" }] : defaultCrumbs(pathname, title));

  return (
    <header className="mb-6">
      <div className="mb-3 flex items-center gap-2">
        {!isHome && (
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2 gap-1 text-muted-foreground"
            onClick={() =>
              window.history.length > 1 ? router.history.back() : router.navigate({ to: "/" })
            }
          >
            <ArrowLeft /> Back
          </Button>
        )}
        <nav aria-label="Breadcrumb" className="min-w-0">
          <ol className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            {trail.map((c, i) => (
              <li key={`${c.label}-${i}`} className="flex items-center gap-1">
                {i > 0 && <ChevronRight className="size-3" />}
                {c.to && i < trail.length - 1 ? (
                  <Link to={c.to} className="hover:text-foreground hover:underline">
                    {c.label}
                  </Link>
                ) : (
                  <span
                    aria-current={i === trail.length - 1 ? "page" : undefined}
                    className={i === trail.length - 1 ? "font-semibold text-foreground" : ""}
                  >
                    {c.label}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </nav>
      </div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-3xl">{title}</h1>
          {description && (
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{description}</p>
          )}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
    </header>
  );
}

import { cn } from "@/lib/utils";

/** Horseshoe magnet mark: yellow body (on navy), amber pole tips. */
export function MagnetMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn("size-8", className)} aria-hidden="true">
      <path
        d="M7 27V14a9 9 0 0 1 18 0v13"
        fill="none"
        stroke="currentColor"
        strokeWidth="5.5"
        strokeLinecap="butt"
      />
      <rect x="4.25" y="21" width="5.5" height="7" rx="1" fill="var(--color-pole)" />
      <rect x="22.25" y="21" width="5.5" height="7" rx="1" fill="var(--color-pole)" />
    </svg>
  );
}

/** Wordmark "Magnet" with the tagline. `compact` hides the tagline. */
export function Logo({
  compact,
  className,
  markClassName = "text-sidebar-primary",
}: {
  compact?: boolean;
  className?: string;
  markClassName?: string;
}) {
  return (
    <div className={cn("flex items-center gap-2.5", className)}>
      <MagnetMark className={markClassName} />
      <div className="leading-tight">
        <div className="font-display text-lg font-bold tracking-tight">
          Magnet <span className="text-[0.7em] font-medium opacity-70">by Hris</span>
        </div>
        {!compact && <div className="text-[0.7rem] font-medium opacity-70">Talent sticks</div>}
      </div>
    </div>
  );
}

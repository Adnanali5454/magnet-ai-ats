import { Link, useRouterState } from "@tanstack/react-router";
import { ArrowRight, ChevronDown, Info, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { canSee } from "@/lib/hubs";
import {
  inferStep,
  nextBestAction,
  readStripOpen,
  stripFeature,
  writeStripOpen,
} from "@/lib/strip";
import { useHomeCounts } from "@/components/nav/useHomeCounts";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { FeatureDetailBody } from "./FeatureDetailBody";

/**
 * "How this works" at the top of every staff feature page, mounted once by the shell. It reads the current route, finds the feature in
 * the registry and shows its steps as a stepper. The state (open or closed) is remembered per feature. It publishes its own height as
 * --strip-h so full-height layouts (pipeline board, calendar, chat) can subtract it.
 */
export function FeatureStrip() {
  const { data: session } = useSession();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const counts = useHomeCounts();
  const f = stripFeature(pathname);
  const allowed = !!f && !!session && canSee(f, session);
  const [open, setOpen] = useState(true);
  const [drawer, setDrawer] = useState(false);
  const ref = useRef<HTMLElement>(null);

  // First visit to a feature shows the steps; after that the person's last choice wins.
  useEffect(() => {
    if (f) setOpen(readStripOpen(f.id) ?? true);
  }, [f?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const root = document.documentElement;
    if (!allowed || !ref.current) {
      root.style.removeProperty("--strip-h");
      return;
    }
    const el = ref.current;
    const set = () => root.style.setProperty("--strip-h", `${el.offsetHeight + 16}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty("--strip-h");
    };
  }, [allowed, open, f?.id]);

  if (!f || !allowed) return null;
  const at = inferStep(f.journey, pathname);
  const action = nextBestAction(f, counts);
  const toggle = () => {
    setOpen((o) => {
      writeStripOpen(f.id, !o);
      return !o;
    });
  };

  return (
    <section
      ref={ref}
      aria-label="How this works"
      data-testid="feature-strip"
      data-feature={f.id}
      className="mb-4 rounded-2xl border bg-card"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className="flex items-center gap-2 rounded-lg px-1 py-1 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronDown
            className={cn(
              "size-4 text-muted-foreground motion-safe:transition-transform",
              !open && "-rotate-90",
            )}
            aria-hidden="true"
          />
          How this works
          <span className="text-xs font-normal text-muted-foreground">
            {at !== null
              ? `You are on step ${at + 1} of ${f.journey.length}`
              : `${f.journey.length} steps`}
          </span>
        </button>
        {action && (
          <Link
            to={action.to}
            className="inline-flex items-center gap-1.5 rounded-full bg-pole/25 px-3 py-1 text-xs font-bold text-pole-text hover:bg-pole/40"
            data-testid="next-best-action"
          >
            <Sparkles className="size-3.5" aria-hidden="true" /> Next best action: {action.text}
          </Link>
        )}
        <button
          type="button"
          onClick={() => setDrawer(true)}
          className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold hover:bg-muted"
        >
          <Info className="size-3.5" aria-hidden="true" /> Details
        </button>
      </div>
      {open && (
        <ol className="flex gap-2 overflow-x-auto px-3 pb-3" aria-label={`Steps for ${f.label}`}>
          {f.journey.map((s, i) => (
            <li
              key={s.title}
              className={cn(
                "flex min-w-[11rem] flex-1 gap-2 rounded-xl border p-2.5 text-xs",
                at === i && "border-primary bg-accent ring-1 ring-primary/50",
              )}
              aria-current={at === i ? "step" : undefined}
            >
              <span className="grid size-5 shrink-0 place-items-center rounded-full bg-primary text-[0.65rem] font-bold text-primary-foreground">
                {i + 1}
              </span>
              <span className="min-w-0">
                <Link
                  to={s.where.split("#")[0] || "/"}
                  hash={s.where.split("#")[1]}
                  className="block font-semibold leading-snug hover:underline"
                >
                  {s.title} <ArrowRight className="inline size-3" aria-hidden="true" />
                </Link>
                <span className="mt-0.5 line-clamp-2 block text-muted-foreground">{s.what}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
      <Dialog open={drawer} onOpenChange={setDrawer}>
        <DialogContent side="right" className="w-[32rem] max-w-full overflow-y-auto p-5">
          <DialogTitle className="pr-8 font-display text-lg font-bold">{f.verb}</DialogTitle>
          <DialogDescription className="mb-4 text-sm text-muted-foreground">
            How {f.label} works.{" "}
            <Link
              to="/feature/$id"
              params={{ id: f.id }}
              onClick={() => setDrawer(false)}
              className="font-semibold text-primary-text hover:underline"
            >
              Open the full page
            </Link>
          </DialogDescription>
          <FeatureDetailBody feature={f} compact />
        </DialogContent>
      </Dialog>
    </section>
  );
}

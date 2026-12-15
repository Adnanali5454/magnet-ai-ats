import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";

interface Stop {
  target: string;
  /** used instead of `target` when the first is not on screen (phone) */
  fallback?: string;
  title: string;
  text: string;
}

const STOPS: Stop[] = [
  {
    target: '[data-tour="sidebar"]',
    fallback: '[data-tour="menu"]',
    title: "Your areas",
    text: "Everything you can do is grouped into areas down the left side. Open one to see its pages. On a phone, tap the menu button.",
  },
  {
    target: '[data-tour="palette"]',
    title: "Search or jump anywhere",
    text: "Press Ctrl K (Cmd K on a Mac) and type what you want to do, for example book interview. It finds pages and guides.",
  },
  {
    target: '[data-tour="map"]',
    title: "Lost? Open the map",
    text: "The map shows every area and action, and the step by step journeys that join them. Press Start on a journey and a small pill keeps you on track.",
  },
  {
    target: '[data-tour="needs-me"]',
    title: "Needs me",
    text: "Amber numbers are things that wait for a person. Start here each morning and work down the list.",
  },
];

const key = (userId: string) => `magnet.tour.v1.${userId}`;
const seen = (userId: string): boolean => {
  try {
    // "magnet.tour.off" is for automated browser tests, so a card never covers a button they click.
    if (window.localStorage.getItem("magnet.tour.off") === "1") return true;
    return window.localStorage.getItem(key(userId)) === "done";
  } catch {
    return true; // storage blocked: never nag
  }
};
const markSeen = (userId: string) => {
  try {
    window.localStorage.setItem(key(userId), "done");
  } catch {
    /* storage unavailable */
  }
};

const visible = (sel?: string): HTMLElement | null => {
  if (!sel) return null;
  const el = document.querySelector<HTMLElement>(sel);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 ? el : null;
};

/**
 * The first visit tour: 4 stops that highlight the sidebar, the search box, the map button and the Needs me list. Shown once for each
 * person (remembered in localStorage), skippable with the button or Esc, and replayable from Help (event `magnet:tour-start`).
 */
export function WelcomeTour({ userId }: { userId: string }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();
  const [active, setActive] = useState(false);
  const [i, setI] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [stops, setStops] = useState<{ stop: Stop; sel: string }[]>([]);

  const begin = useCallback(() => {
    const list = STOPS.flatMap((stop) => {
      const el = visible(stop.target)
        ? stop.target
        : visible(stop.fallback)
          ? stop.fallback!
          : null;
      return el ? [{ stop, sel: el }] : [];
    });
    if (list.length === 0) return;
    setStops(list);
    setI(0);
    setActive(true);
  }, []);

  const finish = useCallback(() => {
    markSeen(userId);
    setActive(false);
  }, [userId]);

  // First visit: start on Home once the page has drawn.
  useEffect(() => {
    if (pathname !== "/" || seen(userId)) return;
    const t = window.setTimeout(begin, 900);
    return () => window.clearTimeout(t);
  }, [pathname, userId, begin]);

  // Replay from Help: go Home first so every stop exists.
  useEffect(() => {
    const onStart = () => {
      if (window.location.pathname !== "/") navigate({ to: "/" });
      window.setTimeout(begin, 700);
    };
    window.addEventListener("magnet:tour-start", onStart);
    return () => window.removeEventListener("magnet:tour-start", onStart);
  }, [begin, navigate]);

  const cur = stops[i];
  useLayoutEffect(() => {
    if (!active || !cur) return;
    const place = () => {
      const el = visible(cur.sel);
      if (el) {
        el.scrollIntoView({ block: "nearest", behavior: "auto" });
        setRect(el.getBoundingClientRect());
      }
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [active, cur]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") finish();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, finish]);

  if (!active || !cur || !rect) return null;
  const last = i === stops.length - 1;
  const vw = typeof window === "undefined" ? 1200 : window.innerWidth;
  const vh = typeof window === "undefined" ? 800 : window.innerHeight;
  const cardW = Math.min(320, vw - 24);
  const left = Math.min(Math.max(12, rect.left), vw - cardW - 12);
  const below = rect.bottom + 12 + 190 < vh;
  const top = below ? rect.bottom + 12 : Math.max(12, rect.top - 12 - 190);
  const toRight = rect.right + 12 + cardW < vw && rect.width < 400 && rect.height > 300;

  return (
    <div className="pointer-events-none fixed inset-0 z-[70]" data-testid="welcome-tour">
      <div
        className="absolute rounded-xl ring-2 ring-primary motion-safe:transition-all"
        style={{
          left: rect.left - 4,
          top: rect.top - 4,
          width: rect.width + 8,
          height: rect.height + 8,
          boxShadow: "0 0 0 9999px rgba(0, 31, 49, 0.55)",
        }}
      />
      <section
        role="region"
        aria-label="Welcome tour"
        className="pointer-events-auto absolute rounded-2xl border bg-popover p-4 text-popover-foreground shadow-2xl"
        style={{
          width: cardW,
          left: toRight ? rect.right + 12 : left,
          top: toRight ? Math.max(12, rect.top + 16) : top,
        }}
      >
        <p className="text-xs font-semibold text-muted-foreground">
          Stop {i + 1} of {stops.length}
        </p>
        <h2 className="mt-0.5 font-display text-base font-bold">{cur.stop.title}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{cur.stop.text}</p>
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            onClick={finish}
            className="h-9 rounded-xl px-3 text-sm font-semibold text-muted-foreground hover:bg-muted"
          >
            Skip tour
          </button>
          <span className="flex-1" />
          {i > 0 && (
            <button
              type="button"
              onClick={() => setI(i - 1)}
              className="h-9 rounded-xl border px-3 text-sm font-semibold hover:bg-muted"
            >
              Back
            </button>
          )}
          <button
            type="button"
            autoFocus
            onClick={() => (last ? finish() : setI(i + 1))}
            className="h-9 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:brightness-95"
          >
            {last ? "Done" : "Next"}
          </button>
        </div>
      </section>
    </div>
  );
}

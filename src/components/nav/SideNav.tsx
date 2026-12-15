import { Link } from "@tanstack/react-router";
import { ChevronDown, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Logo } from "@/components/shell/Logo";
import { Tooltip } from "@/components/ui/tooltip";
import {
  currentFeature,
  hubNeeds,
  needsMeTotal,
  sidebarFor,
  type Feature,
  type HomeCounts,
  type HubView,
  type NavSession,
} from "@/lib/hubs";
import { cn } from "@/lib/utils";

/** Amber count: things waiting for a person. Hidden at zero. */
function Count({ n, label }: { n: number; label?: string }) {
  if (!n) return null;
  return (
    <span
      className="ml-auto grid min-w-[1.35rem] place-items-center rounded-full bg-pole px-1.5 text-[0.7rem] font-bold leading-5 text-pole-foreground"
      aria-label={label ?? `${n} waiting`}
    >
      {n > 99 ? "99+" : n}
    </span>
  );
}

const rowBase =
  "group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-semibold transition-colors outline-none focus-visible:ring-2 focus-visible:ring-sidebar-primary";

function ChildLink({
  to,
  label,
  active,
  count,
  soon,
  onNavigate,
}: {
  to: string;
  label: string;
  active: boolean;
  count?: number;
  soon?: boolean;
  onNavigate?: () => void;
}) {
  return (
    <Link
      to={to}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex items-center gap-2 rounded-lg py-2 pl-3 pr-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-sidebar-primary",
        active
          ? "bg-sidebar-accent font-semibold text-sidebar-accent-foreground"
          : "text-sidebar-muted hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
      )}
    >
      <span className="truncate">{label}</span>
      {soon && (
        <span className="rounded bg-sidebar-border px-1.5 text-[0.65rem] font-medium">Soon</span>
      )}
      <Count n={count ?? 0} />
    </Link>
  );
}

function featureCount(f: Feature, counts: HomeCounts | undefined): number {
  return f.needs && counts ? (counts[f.needs] ?? 0) : 0;
}

function HubRow({
  view,
  counts,
  currentId,
  open,
  onToggle,
  onNavigate,
  pathname,
}: {
  view: HubView;
  counts: HomeCounts | undefined;
  currentId: string | undefined;
  open: boolean;
  onToggle: () => void;
  onNavigate?: () => void;
  pathname: string;
}) {
  const panel = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const holdsCurrent =
    view.rows.some((r) => r.id === currentId) || pathname === `/hub/${view.hub.id}`;
  const needs = hubNeeds(view, counts);
  const Icon = view.hub.icon;
  return (
    <li>
      <button
        ref={btn}
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        onClick={onToggle}
        className={cn(
          rowBase,
          holdsCurrent && !open ? "bg-sidebar-accent/60 text-sidebar-foreground" : "",
          holdsCurrent && open ? "text-sidebar-foreground" : "",
          !holdsCurrent
            ? "text-sidebar-muted hover:bg-sidebar-accent/60 hover:text-sidebar-foreground"
            : "",
        )}
      >
        <Icon
          className={cn("size-[1.1rem] shrink-0", holdsCurrent && "text-sidebar-primary")}
          aria-hidden="true"
        />
        <span className="flex-1 truncate">{view.hub.short ?? view.hub.label}</span>
        {!open && <Count n={needs} label={`${needs} waiting in ${view.hub.label}`} />}
        <ChevronDown
          className={cn("size-4 shrink-0 transition-transform", open && "rotate-180")}
          aria-hidden="true"
        />
      </button>
      {open && (
        <ul
          id={panel}
          className="mb-1 ml-5 mt-0.5 space-y-0.5 border-l border-sidebar-border pl-2"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              onToggle();
              btn.current?.focus();
            }
          }}
        >
          {view.merged === undefined && (
            <li>
              <ChildLink
                to={`/hub/${view.hub.id}`}
                label={`All of ${view.hub.label}`}
                active={pathname === `/hub/${view.hub.id}`}
                onNavigate={onNavigate}
              />
            </li>
          )}
          {view.rows.map((f) => (
            <li key={f.id}>
              <ChildLink
                to={f.route}
                label={f.label}
                active={f.id === currentId}
                count={featureCount(f, counts)}
                soon={f.status === "soon"}
                onNavigate={onNavigate}
              />
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

const COLLAPSE_KEY = "magnet.sidebar.collapsed";
export function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSE_KEY) === "1";
  } catch {
    return false;
  }
}
export function writeCollapsed(v: boolean) {
  try {
    window.localStorage.setItem(COLLAPSE_KEY, v ? "1" : "0");
  } catch {
    /* private window: the toggle still works for this visit */
  }
}

export function SideNav({
  session,
  pathname,
  counts,
  collapsed = false,
  onToggleCollapsed,
  onNavigate,
}: {
  session: NavSession;
  pathname: string;
  counts: HomeCounts | undefined;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  onNavigate?: () => void;
}) {
  const model = sidebarFor(session);
  const current = currentFeature(session, pathname);
  const currentId = current?.id;
  const activeHub = (() => {
    const m = /^\/hub\/([a-z-]+)/.exec(pathname);
    if (m) return m[1];
    return current?.hub;
  })();
  const [openIds, setOpenIds] = useState<Set<string>>(() => new Set());
  // The area you are in opens by itself when the page changes.
  useEffect(() => {
    if (!activeHub) return;
    const row = model.hubs.find(
      (h) => h.hub.id === activeHub || h.merged?.includes(activeHub as never),
    );
    if (row) setOpenIds((s) => (s.has(row.hub.id) ? s : new Set(s).add(row.hub.id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeHub]);
  const toggle = (id: string) =>
    setOpenIds((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const total = needsMeTotal(counts);

  if (collapsed) {
    const icons: {
      id: string;
      label: string;
      to: string;
      Icon: HubView["hub"]["icon"];
      n: number;
      active: boolean;
    }[] = [
      ...(model.needsMe
        ? [
            {
              id: "today",
              label: "Needs me",
              to: "/",
              Icon: model.needsMe.hub.icon,
              n: total,
              active: pathname === "/" || current?.hub === "today",
            },
          ]
        : []),
      ...model.hubs.map((h) => ({
        id: h.hub.id,
        label: h.hub.label,
        to: h.merged ? (h.rows[0]?.route ?? "/") : `/hub/${h.hub.id}`,
        Icon: h.hub.icon,
        n: hubNeeds(h, counts),
        active: h.hub.id === activeHub || !!h.merged?.includes(activeHub as never),
      })),
      ...model.footer.map((h) => ({
        id: h.hub.id,
        label: h.hub.label,
        to: `/hub/${h.hub.id}`,
        Icon: h.hub.icon,
        n: 0,
        active: h.hub.id === activeHub,
      })),
    ];
    return (
      <div className="flex h-full flex-col items-center bg-sidebar py-4 text-sidebar-foreground">
        <Link to="/" aria-label="Magnet, home" className="mb-4">
          <Logo compact markClassName="text-sidebar-primary" className="[&_div]:hidden" />
        </Link>
        <nav
          aria-label="Main"
          className="flex flex-1 flex-col items-center gap-1 overflow-y-auto px-2"
        >
          {icons.map(({ id, label, to, Icon, n, active }) => (
            <Tooltip key={id} label={label}>
              <Link
                to={to}
                aria-label={n ? `${label}, ${n} waiting` : label}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative grid size-11 place-items-center rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-sidebar-primary",
                  active
                    ? "bg-sidebar-accent text-sidebar-primary"
                    : "text-sidebar-muted hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
                )}
              >
                <Icon className="size-5" aria-hidden="true" />
                {n > 0 && (
                  <span
                    className="absolute right-1.5 top-1.5 size-2.5 rounded-full bg-pole"
                    aria-hidden="true"
                  />
                )}
              </Link>
            </Tooltip>
          ))}
        </nav>
        <Tooltip label="Expand the menu">
          <button
            type="button"
            onClick={onToggleCollapsed}
            aria-label="Expand the menu"
            className="mt-2 grid size-11 place-items-center rounded-xl text-sidebar-muted outline-none hover:bg-sidebar-accent/60 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-primary"
          >
            <PanelLeftOpen className="size-5" aria-hidden="true" />
          </button>
        </Tooltip>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col bg-sidebar text-sidebar-foreground">
      <div className="px-5 pb-3 pt-5">
        <Link to="/" onClick={onNavigate} aria-label="Magnet, home">
          <Logo />
        </Link>
      </div>
      <nav aria-label="Main" className="flex-1 overflow-y-auto px-3 py-2">
        {model.needsMe && (
          <section aria-label="Needs me" className="mb-3 rounded-2xl bg-sidebar-accent/50 p-1.5">
            <div className="flex items-center gap-2 px-2.5 pb-1 pt-1.5 text-xs font-bold uppercase tracking-wider text-sidebar-muted">
              <span>Needs me</span>
              <Count n={total} label={`${total} things need you`} />
            </div>
            <ul className="space-y-0.5">
              {model.needsMe.rows.map((f) => (
                <li key={f.id}>
                  <ChildLink
                    to={f.route}
                    label={f.id === "home" ? "Home" : f.label}
                    active={f.id === currentId}
                    count={f.id === "home" ? 0 : featureCount(f, counts)}
                    onNavigate={onNavigate}
                  />
                </li>
              ))}
            </ul>
          </section>
        )}
        <ul className="space-y-1">
          {model.hubs.map((h) => (
            <HubRow
              key={h.hub.id}
              view={h}
              counts={counts}
              currentId={currentId}
              open={openIds.has(h.hub.id)}
              onToggle={() => toggle(h.hub.id)}
              onNavigate={onNavigate}
              pathname={pathname}
            />
          ))}
        </ul>
      </nav>
      <nav
        aria-label="Setup and help"
        className="flex items-center gap-1 border-t border-sidebar-border px-3 py-3"
      >
        {model.footer.map((h) => {
          const Icon = h.hub.icon;
          const active = h.hub.id === activeHub;
          return (
            <Link
              key={h.hub.id}
              to="/hub/$hub"
              params={{ hub: h.hub.id }}
              onClick={onNavigate}
              aria-current={pathname === `/hub/${h.hub.id}` ? "page" : undefined}
              className={cn(
                "flex flex-1 items-center justify-center gap-2 rounded-xl px-2 py-2 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-sidebar-primary",
                active
                  ? "bg-sidebar-accent text-sidebar-foreground"
                  : "text-sidebar-muted hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
              )}
            >
              <Icon className="size-[1.1rem]" aria-hidden="true" />
              {h.hub.label}
            </Link>
          );
        })}
        {onToggleCollapsed && (
          <Tooltip label="Make the menu narrow">
            <button
              type="button"
              onClick={onToggleCollapsed}
              aria-label="Make the menu narrow"
              className="hidden size-10 place-items-center rounded-xl text-sidebar-muted outline-none hover:bg-sidebar-accent/60 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-primary lg:grid"
            >
              <PanelLeftClose className="size-[1.1rem]" aria-hidden="true" />
            </button>
          </Tooltip>
        )}
      </nav>
    </div>
  );
}

/** Bottom bar on phones: Needs me, the first three areas and the full menu. */
export function BottomBar({
  session,
  pathname,
  counts,
  onOpenMenu,
}: {
  session: NavSession;
  pathname: string;
  counts: HomeCounts | undefined;
  onOpenMenu: () => void;
}) {
  const model = sidebarFor(session);
  const current = currentFeature(session, pathname);
  const total = needsMeTotal(counts);
  const items = [
    ...(model.needsMe
      ? [
          {
            id: "today",
            label: "Needs me",
            to: "/",
            Icon: model.needsMe.hub.icon,
            n: total,
            active: pathname === "/" || current?.hub === "today",
          },
        ]
      : []),
    ...model.hubs.slice(0, 3).map((h) => ({
      id: h.hub.id,
      label: h.hub.label.split(" ")[0],
      to: h.merged ? (h.rows[0]?.route ?? "/") : `/hub/${h.hub.id}`,
      Icon: h.hub.icon,
      n: hubNeeds(h, counts),
      active: h.hub.id === current?.hub || pathname === `/hub/${h.hub.id}`,
    })),
  ];
  return (
    <nav
      aria-label="Quick menu"
      className="fixed inset-x-0 bottom-0 z-40 grid border-t border-sidebar-border bg-sidebar pb-[env(safe-area-inset-bottom)] text-sidebar-foreground lg:hidden"
      style={{ gridTemplateColumns: `repeat(${items.length + 1}, minmax(0, 1fr))` }}
    >
      {items.map(({ id, label, to, Icon, n, active }) => (
        <Link
          key={id}
          to={to}
          aria-current={active ? "page" : undefined}
          className={cn(
            "relative flex min-h-14 flex-col items-center justify-center gap-0.5 text-[0.7rem] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sidebar-primary",
            active ? "text-sidebar-primary" : "text-sidebar-muted",
          )}
        >
          <Icon className="size-5" aria-hidden="true" />
          <span className="max-w-full truncate px-1">{label}</span>
          {n > 0 && (
            <span
              className="absolute right-[28%] top-2 size-2.5 rounded-full bg-pole"
              aria-label={`${n} waiting`}
            />
          )}
        </Link>
      ))}
      <button
        type="button"
        onClick={onOpenMenu}
        className="flex min-h-14 flex-col items-center justify-center gap-0.5 text-[0.7rem] font-semibold text-sidebar-muted outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sidebar-primary"
      >
        <PanelLeftOpen className="size-5" aria-hidden="true" />
        Menu
      </button>
    </nav>
  );
}

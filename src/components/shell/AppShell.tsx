import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Keyboard, LogOut, Map as MapIcon, Menu, Moon, Search, Sun } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipProvider } from "@/components/ui/tooltip";
import { useTheme } from "@/hooks/use-theme";
import { api } from "@/lib/api";
import { SideNav, BottomBar, readCollapsed, writeCollapsed } from "@/components/nav/SideNav";
import { useHomeCounts } from "@/components/nav/useHomeCounts";
import { featuresFor } from "@/lib/hubs";
import { roleNames } from "@/lib/roles";
import { SESSION_KEY, initials, type SessionData } from "@/lib/session";
import { Toaster } from "@/components/ats/toast";
import { AskPanel } from "@/components/ask/AskPanel";
import { cn } from "@/lib/utils";
import { FeatureStrip } from "@/components/feature/FeatureStrip";
import { JourneyPill } from "@/components/map/JourneyPill";
import { WelcomeTour } from "@/components/tour/WelcomeTour";
import { CommandPalette } from "./CommandPalette";
import { Logo } from "./Logo";
import { ShortcutHelp } from "./ShortcutHelp";

const typing = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
};

export function AppShell({ session, children }: { session: SessionData; children: ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { toggle } = useTheme();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const counts = useHomeCounts();
  useEffect(() => setCollapsed(readCollapsed()), []);
  const toggleCollapsed = useCallback(() => {
    setCollapsed((c) => {
      writeCollapsed(!c);
      return !c;
    });
  }, []);
  const gPending = useRef<number | null>(null);
  const { user } = session;

  const signOut = useCallback(async () => {
    await api("/logout", { method: "POST", body: {} }).catch(() => undefined);
    qc.removeQueries({ queryKey: SESSION_KEY });
    navigate({ to: "/auth", replace: true });
  }, [navigate, qc]);

  // Close the phone menu whenever the page changes.
  useEffect(() => setNavOpen(false), [pathname]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((o) => !o);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      if (e.key === "/") {
        e.preventDefault();
        setPaletteOpen(true);
      } else if (e.key === "?") {
        e.preventDefault();
        setHelpOpen(true);
      } else if (gPending.current) {
        const target = featuresFor(session).find((n) => n.goKey === e.key.toLowerCase());
        window.clearTimeout(gPending.current);
        gPending.current = null;
        if (target) {
          e.preventDefault();
          navigate({ to: target.route });
        }
      } else if (e.key.toLowerCase() === "g") {
        gPending.current = window.setTimeout(() => (gPending.current = null), 1200);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, session]);

  useEffect(() => {
    const open = () => setHelpOpen(true);
    window.addEventListener("magnet:shortcuts-open", open);
    return () => window.removeEventListener("magnet:shortcuts-open", open);
  }, []);

  return (
    <TooltipProvider>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:rounded-lg focus:bg-primary focus:px-4 focus:py-2 focus:text-primary-foreground"
      >
        Skip to content
      </a>
      <div
        className={cn(
          "min-h-screen lg:grid",
          collapsed ? "lg:grid-cols-[4.75rem_1fr]" : "lg:grid-cols-[16.5rem_1fr]",
        )}
      >
        <aside
          className="sticky top-0 hidden h-screen lg:block"
          aria-label="Sidebar"
          data-tour="sidebar"
        >
          <SideNav
            session={session}
            pathname={pathname}
            counts={counts}
            collapsed={collapsed}
            onToggleCollapsed={toggleCollapsed}
          />
        </aside>

        <div className="flex min-w-0 flex-col">
          <header className="sticky top-0 z-30 flex h-16 items-center gap-2 border-b bg-background/85 px-3 backdrop-blur sm:px-6">
            <Button
              variant="ghost"
              size="icon"
              className="lg:hidden"
              data-tour="menu"
              aria-label="Open menu"
              onClick={() => setNavOpen(true)}
            >
              <Menu />
            </Button>
            <Link to="/" className="mr-1 lg:hidden" aria-label="Home">
              <Logo
                compact
                markClassName="text-primary"
                className="[&_.font-display]:hidden sm:[&_.font-display]:block"
              />
            </Link>
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              data-tour="palette"
              className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-xl border border-input bg-card px-3 text-left text-sm text-muted-foreground hover:border-ring sm:max-w-md"
              aria-label="Search or jump to a page"
            >
              <Search className="size-4 shrink-0" aria-hidden="true" />
              <span className="truncate">Search or jump to...</span>
              <kbd className="ml-auto hidden rounded border bg-muted px-1.5 text-[0.65rem] sm:inline">
                Ctrl K
              </kbd>
            </button>
            <div className="ml-auto flex items-center gap-1">
              {session.devLogin && (
                <Badge
                  variant="warning"
                  className="hidden sm:inline-flex"
                  title="Development sign-in is on. It never works in production."
                >
                  Dev sign-in
                </Badge>
              )}
              <Tooltip label="Map: where is everything">
                <Button variant="ghost" size="icon" asChild data-tour="map">
                  <Link to="/map" aria-label="Open the map">
                    <MapIcon />
                  </Link>
                </Button>
              </Tooltip>
              <Tooltip label="Keyboard shortcuts (?)">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Keyboard shortcuts"
                  className="hidden sm:inline-flex"
                  onClick={() => setHelpOpen(true)}
                >
                  <Keyboard />
                </Button>
              </Tooltip>
              <Tooltip label="Light or dark mode">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Switch light or dark mode"
                  onClick={toggle}
                >
                  <Sun className="hidden dark:block" />
                  <Moon className="dark:hidden" />
                </Button>
              </Tooltip>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    className="ml-1 grid size-10 place-items-center rounded-full bg-primary text-sm font-bold text-primary-foreground"
                    aria-label="Your account"
                  >
                    {initials(user.name)}
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuLabel>
                    <div className="text-sm font-semibold text-foreground">{user.name}</div>
                    <div>{user.email}</div>
                    <div className="mt-1">{roleNames(user.roles).join(", ") || "No role yet"}</div>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => navigate({ to: "/settings" })}>
                    Settings
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setHelpOpen(true)}>
                    <Keyboard /> Keyboard shortcuts
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={signOut}>
                    <LogOut /> Sign out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </header>

          <main
            id="main"
            className={cn(
              "mx-auto w-full flex-1 px-4 py-6 pb-24 sm:px-6 sm:py-8 sm:pb-24",
              /^\/jobs\/[^/]+/.test(pathname) ? "max-w-none" : "max-w-6xl",
            )}
          >
            <FeatureStrip />
            {children}
          </main>
        </div>
      </div>

      <BottomBar
        session={session}
        pathname={pathname}
        counts={counts}
        onOpenMenu={() => setNavOpen(true)}
      />
      <Toaster />
      <JourneyPill userId={user.id} />
      <WelcomeTour userId={user.id} />
      <AskPanel />
      <Dialog open={navOpen} onOpenChange={setNavOpen}>
        <DialogContent side="left" hideClose className="p-0">
          <DialogTitle className="sr-only">Menu</DialogTitle>
          <DialogDescription className="sr-only">Magnet pages</DialogDescription>
          <SideNav
            session={session}
            pathname={pathname}
            counts={counts}
            onNavigate={() => setNavOpen(false)}
          />
        </DialogContent>
      </Dialog>
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        onToggleTheme={toggle}
        onShowShortcuts={() => setHelpOpen(true)}
        onSignOut={signOut}
      />
      <ShortcutHelp open={helpOpen} onOpenChange={setHelpOpen} />
    </TooltipProvider>
  );
}

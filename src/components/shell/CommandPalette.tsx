import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { History, Keyboard, LogOut, Moon, Search, Sparkles, User } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { paletteEntriesFor, paletteValue } from "@/lib/hubs";
import { useSession } from "@/lib/session";
import { Badge } from "@/components/ui/badge";
import { app, qs } from "@/lib/app-api";
import { useAskContext } from "@/lib/ask-context";
import type { SearchResponse } from "@/lib/search-types";

/**
 * Palette ranking: every word you type must appear somewhere in the entry (title, description, hub or keywords), and earlier
 * matches in the title rank higher. Beats fuzzy letter matching for "what do I want to do" searches.
 */
function rank(value: string, search: string): number {
  const v = value.toLowerCase();
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 1;
  let score = 0;
  for (const w of words) {
    const at = v.indexOf(w);
    if (at < 0) return 0;
    score += 1 / (1 + at / 40);
  }
  return Math.min(1, score / words.length);
}

export function CommandPalette({
  open,
  onOpenChange,
  onToggleTheme,
  onShowShortcuts,
  onSignOut,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onToggleTheme: () => void;
  onShowShortcuts: () => void;
  onSignOut: () => void;
}) {
  const navigate = useNavigate();
  const ctx = useAskContext();
  const { data: session } = useSession();
  const entries = useMemo(() => paletteEntriesFor(session), [session]);
  const areas = entries.filter((e) => e.kind === "hub");
  const features = entries.filter((e) => e.kind === "feature");
  const journeys = entries.filter((e) => e.kind === "journey");
  const [text, setText] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebounced(text.trim()), 200);
    return () => clearTimeout(t);
  }, [text]);
  useEffect(() => {
    if (!open) setText("");
  }, [open]);
  const people = useQuery({
    queryKey: ["palette-search", debounced],
    enabled: open && debounced.length >= 2,
    queryFn: () => app<SearchResponse>(`/search/candidates${qs({ q: debounced, limit: 6 })}`),
    staleTime: 30_000,
  });
  const run = (fn: () => void) => {
    onOpenChange(false);
    fn();
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        hideClose
        className="max-w-xl overflow-hidden p-0"
        aria-describedby="palette-desc"
      >
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <DialogDescription id="palette-desc" className="sr-only">
          Type to jump to a page or run an action.
        </DialogDescription>
        <Command filter={rank}>
          <CommandInput
            placeholder="What do you want to do? For example: score resumes, book interview"
            autoFocus
            value={text}
            onValueChange={setText}
          />
          <CommandList>
            {debounced.length < 2 && (
              <CommandEmpty>Nothing matches. Keep typing to search people.</CommandEmpty>
            )}
            {debounced.length >= 2 && (
              <CommandGroup heading="People" forceMount>
                {people.data?.data.map((h) => (
                  <CommandItem
                    key={h.id}
                    forceMount
                    value={`person ${h.id}`}
                    onSelect={() =>
                      run(() =>
                        navigate({ to: "/candidates/$candidateId", params: { candidateId: h.id } }),
                      )
                    }
                  >
                    <User aria-hidden="true" />
                    <span className="flex-1 truncate">
                      {h.full_name}
                      <span className="ml-2 text-muted-foreground">
                        {[h.current_title, h.city].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                    <Badge variant="muted">{h.relevance}%</Badge>
                  </CommandItem>
                ))}
                {people.isFetching && !people.data && (
                  <div className="px-3 py-2 text-sm text-muted-foreground">Searching...</div>
                )}
                <CommandItem
                  forceMount
                  value={`search everyone ${debounced}`}
                  onSelect={() => run(() => navigate({ to: "/search", search: { q: debounced } }))}
                >
                  <Search aria-hidden="true" /> Search everyone for "{debounced}"
                </CommandItem>
              </CommandGroup>
            )}
            <CommandGroup heading="Areas">
              {areas.map((e) => (
                <CommandItem
                  key={e.id}
                  value={paletteValue(e)}
                  onSelect={() => run(() => navigate({ to: e.route }))}
                >
                  <e.icon aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{e.label}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {e.description}
                    </span>
                  </span>
                  <Badge variant="muted">Area</Badge>
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandGroup heading="Things you can do">
              {features.map((e) => (
                <CommandItem
                  key={e.id}
                  value={paletteValue(e)}
                  onSelect={() => run(() => navigate({ to: e.route }))}
                >
                  <e.icon aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{e.label}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {e.description}
                    </span>
                  </span>
                  {e.status === "soon" && <Badge variant="muted">Soon</Badge>}
                  <Badge variant="muted" className="hidden sm:inline-flex">
                    {e.hubLabel}
                  </Badge>
                  {e.goKey && (
                    <kbd className="hidden rounded border bg-muted px-1.5 text-[0.65rem] text-muted-foreground sm:inline">
                      g {e.goKey}
                    </kbd>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandGroup heading="Step by step guides">
              {journeys.map((e) => (
                <CommandItem
                  key={e.id}
                  value={paletteValue(e)}
                  onSelect={() => run(() => navigate({ to: e.route }))}
                >
                  <e.icon aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{e.label}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {e.description}
                    </span>
                  </span>
                  <Badge variant="muted">Guide</Badge>
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandGroup heading="Actions">
              <CommandItem
                value="search everyone find candidates by meaning"
                onSelect={() => run(() => navigate({ to: "/search", search: { q: "" } }))}
              >
                <Search aria-hidden="true" /> Search everyone
              </CommandItem>
              <CommandItem
                value="ask magnet assistant chat question"
                onSelect={() => run(() => window.dispatchEvent(new CustomEvent("magnet:ask-open")))}
              >
                <Sparkles aria-hidden="true" /> Ask Magnet{ctx.label ? ` about ${ctx.label}` : ""}
              </CommandItem>
              {ctx.kind === "job" && (
                <CommandItem
                  value="find past candidates rediscover for this job"
                  onSelect={() =>
                    run(() => window.dispatchEvent(new CustomEvent("magnet:rediscover")))
                  }
                >
                  <History aria-hidden="true" /> Find past candidates for this job
                </CommandItem>
              )}
              <CommandItem value="toggle dark mode theme" onSelect={() => run(onToggleTheme)}>
                <Moon aria-hidden="true" /> Switch light or dark mode
              </CommandItem>
              <CommandItem value="keyboard shortcuts help" onSelect={() => run(onShowShortcuts)}>
                <Keyboard aria-hidden="true" /> Keyboard shortcuts
              </CommandItem>
              <CommandItem value="sign out log out" onSelect={() => run(onSignOut)}>
                <LogOut aria-hidden="true" /> Sign out
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

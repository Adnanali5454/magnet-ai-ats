import { useQuery } from "@tanstack/react-query";
import { History, Sparkles, SquarePen } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { app } from "@/lib/app-api";
import type { AskConfigView } from "@/lib/search-types";
import { AskChat, HistoryList } from "./AskChat";

const LAST = "magnet.ask.last";
const read = () => {
  try {
    return window.sessionStorage.getItem(LAST);
  } catch {
    return null;
  }
};
const write = (id: string | null) => {
  try {
    if (id) window.sessionStorage.setItem(LAST, id);
    else window.sessionStorage.removeItem(LAST);
  } catch {
    /* private window: the chat still works */
  }
};

/** The chat panel on every staff page: a button at the bottom right (and Ctrl K > Ask Magnet) opens it beside the page. */
export function AskPanel() {
  const [open, setOpen] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [id, setId] = useState<string | null>(null);
  const cfg = useQuery({
    queryKey: ["ask-config"],
    queryFn: () => app<AskConfigView>("/ask/config"),
    staleTime: 60_000,
  });
  useEffect(() => {
    const o = () => setOpen(true);
    window.addEventListener("magnet:ask-open", o);
    return () => window.removeEventListener("magnet:ask-open", o);
  }, []);
  useEffect(() => {
    if (open && id === null) setId(read());
  }, [open, id]);
  const change = (next: string | null) => {
    setId(next);
    write(next);
  };
  if (cfg.data && !cfg.data.enabled) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="fixed bottom-20 right-4 z-40 flex h-12 lg:bottom-4 items-center gap-2 rounded-full bg-primary px-4 text-sm font-bold text-primary-foreground shadow-lg hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        aria-label="Ask Magnet"
        data-testid="ask-launcher"
      >
        <Sparkles className="size-5" aria-hidden="true" />
        <span className="hidden sm:inline">Ask Magnet</span>
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent side="right" className="flex flex-col p-0" aria-describedby="ask-desc">
          <div className="flex items-center gap-2 border-b px-4 py-3 pr-12">
            <Sparkles className="size-5 text-primary-text" aria-hidden="true" />
            <DialogTitle className="text-base font-bold">Ask Magnet</DialogTitle>
            {cfg.data?.mock && <Badge variant="muted">Mock AI</Badge>}
            <div className="ml-auto flex gap-1">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Chat history"
                aria-pressed={showHistory}
                onClick={() => setShowHistory((s) => !s)}
              >
                <History />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label="New chat"
                onClick={() => {
                  change(null);
                  setShowHistory(false);
                }}
              >
                <SquarePen />
              </Button>
            </div>
          </div>
          <DialogDescription id="ask-desc" className="sr-only">
            Ask questions about your hiring. Changes are only made after you press Confirm on a
            card.
          </DialogDescription>
          {showHistory ? (
            <HistoryList
              className="flex-1 p-3"
              activeId={id}
              onPick={(c) => {
                change(c);
                setShowHistory(false);
              }}
              onNew={() => {
                change(null);
                setShowHistory(false);
              }}
            />
          ) : (
            <AskChat conversationId={id} onConversation={change} />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

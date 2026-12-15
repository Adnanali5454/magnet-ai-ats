import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { featuresFor } from "@/lib/hubs";
import { useSession } from "@/lib/session";

const isMac = () => typeof navigator !== "undefined" && /mac/i.test(navigator.platform);

const GENERAL: [string[], string][] = [
  [["Ctrl/Cmd", "K"], "Open the command palette"],
  [["/"], "Search"],
  [["?"], "Show this help"],
  [["Esc"], "Close a window"],
];

function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="flex gap-1">
      {keys.map((k) => (
        <kbd key={k} className="rounded-md border bg-muted px-1.5 py-0.5 text-xs font-semibold">
          {k === "Ctrl/Cmd" ? (isMac() ? "Cmd" : "Ctrl") : k}
        </kbd>
      ))}
    </span>
  );
}

export function ShortcutHelp({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const { data: session } = useSession();
  const goTo = featuresFor(session).filter((f) => f.goKey);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[80vh] max-w-xl overflow-y-auto">
        <DialogTitle className="text-lg">Keyboard shortcuts</DialogTitle>
        <DialogDescription className="mt-1 text-sm text-muted-foreground">
          Magnet is built to be used without the mouse.
        </DialogDescription>
        <h3 className="mt-5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Anywhere
        </h3>
        <ul className="mt-2 divide-y">
          {GENERAL.map(([k, label]) => (
            <li key={label} className="flex items-center justify-between py-2 text-sm">
              {label} <Keys keys={k} />
            </li>
          ))}
        </ul>
        <h3 className="mt-5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Go to (press G, then the key)
        </h3>
        <ul className="mt-2 grid gap-x-6 sm:grid-cols-2">
          {goTo.map((n) => (
            <li key={n.id} className="flex items-center justify-between border-b py-2 text-sm">
              {n.label} <Keys keys={["G", (n.goKey ?? "").toUpperCase()]} />
            </li>
          ))}
        </ul>
        <p className="mt-5 text-xs text-muted-foreground">
          On the pipeline, J and K move between cards, E opens one and R rejects with a reason.
        </p>
      </DialogContent>
    </Dialog>
  );
}

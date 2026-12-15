/** Layout of the public pages (portal, employer form, approval link): no staff shell, mobile first, not indexed. */
import type { ReactNode } from "react";

export function PublicShell({
  children,
  title,
  wide,
}: {
  children: ReactNode;
  title?: string;
  wide?: boolean;
}) {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:rounded focus:bg-card focus:p-2"
      >
        Skip to the content
      </a>
      <header className="border-b border-input bg-card">
        <div
          className={`mx-auto flex items-center justify-between px-4 py-3 ${wide ? "max-w-5xl" : "max-w-2xl"}`}
        >
          <span className="font-display text-lg font-bold">Magnet</span>
          {title && <span className="truncate pl-3 text-sm text-muted-foreground">{title}</span>}
        </div>
      </header>
      <main
        id="main"
        className={`mx-auto px-4 py-6 ${wide ? "max-w-5xl" : "max-w-2xl"}`}
        tabIndex={-1}
      >
        {children}
      </main>
      <footer className="mx-auto max-w-5xl px-4 pb-8 text-xs text-muted-foreground">
        Questions about your data? Write to the hiring team or the grievance contact on our careers
        page.
      </footer>
    </div>
  );
}

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  HeadContent,
  Link,
  Outlet,
  Scripts,
  createRootRouteWithContext,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import appCss from "../styles.css?url";
import { Button } from "@/components/ui/button";
import { THEME_INIT_SCRIPT } from "@/hooks/use-theme";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: ({ matches }) => {
    // the public careers pages use the system font: no third party request, faster first paint
    const publicSite = matches.some(
      (m) =>
        m.routeId.startsWith("/careers") ||
        m.routeId.startsWith("/j/") ||
        m.routeId.startsWith("/t/") ||
        m.routeId.startsWith("/f/") ||
        m.routeId.startsWith("/schedule") ||
        m.routeId.startsWith("/checkin"),
    );
    return {
      meta: [
        { charSet: "utf-8" },
        { name: "viewport", content: "width=device-width, initial-scale=1" },
        { title: "Magnet" },
        {
          name: "description",
          content:
            "Magnet: the company's AI-first applicant tracking system. Talent sticks.",
        },
        { name: "theme-color", content: "#001f31" },
      ],
      links: [
        ...(publicSite
          ? []
          : [
              { rel: "preconnect", href: "https://fonts.googleapis.com" },
              {
                rel: "preconnect",
                href: "https://fonts.gstatic.com",
                crossOrigin: "anonymous" as const,
              },
              {
                rel: "stylesheet",
                href: "https://fonts.googleapis.com/css2?family=Sora:wght@400;500;600;700;800&family=Manrope:wght@400;450;500;600;700&display=swap",
              },
            ]),
        { rel: "stylesheet", href: appCss },
        { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      ],
    };
  },
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFound,
  errorComponent: ErrorScreen,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      data-careers-prefix={
        import.meta.env.SSR ? (process.env.CAREERS_HOST_PREFIX ?? "careers.") : undefined
      }
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  return (
    <QueryClientProvider client={queryClient}>
      <Outlet />
    </QueryClientProvider>
  );
}

function Centered({
  title,
  text,
  children,
}: {
  title: string;
  text: string;
  children?: ReactNode;
}) {
  return (
    <div className="grid min-h-screen place-items-center px-4">
      <div className="max-w-md text-center">
        <h1 className="text-2xl">{title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{text}</p>
        <div className="mt-6 flex justify-center gap-2">{children}</div>
      </div>
    </div>
  );
}

function NotFound() {
  return (
    <Centered
      title="We could not find that page"
      text="The link may be old, or the page may have moved."
    >
      <Button asChild>
        <Link to="/">Go to Home</Link>
      </Button>
    </Centered>
  );
}

function ErrorScreen({ error, reset }: { error: unknown; reset: () => void }) {
  console.error(error);
  return (
    <Centered
      title="This page did not load"
      text="Something went wrong on our side. You can try again or go back home."
    >
      <Button onClick={reset}>Try again</Button>
      <Button asChild variant="outline">
        <a href="/">Go to Home</a>
      </Button>
    </Centered>
  );
}

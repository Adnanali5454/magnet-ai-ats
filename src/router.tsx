import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";

/** True when the visitor reached us on the careers address (host starts with CAREERS_HOST_PREFIX, default "careers."). */
function onCareersHost(hostname: string): boolean {
  const prefix = (
    import.meta.env.SSR
      ? (process.env.CAREERS_HOST_PREFIX ?? "careers.")
      : (document.documentElement.dataset.careersPrefix ?? "careers.")
  ).toLowerCase();
  return prefix.length > 0 && hostname.toLowerCase().startsWith(prefix);
}

export const getRouter = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { refetchOnWindowFocus: false } },
  });
  return createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    // on the careers address the root path is the careers home; the staff app is blocked there by src/server/careers/gate.ts
    rewrite: {
      input: ({ url }) => {
        if (url.pathname === "/" && onCareersHost(url.hostname)) url.pathname = "/careers";
        return url;
      },
      output: ({ url }) => {
        if (url.pathname === "/careers" && onCareersHost(url.hostname)) url.pathname = "/";
        return url;
      },
    },
    defaultPreloadStaleTime: 0,
  });
};

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}

import { Outlet, createFileRoute, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { AppShell } from "@/components/shell/AppShell";
import { Skeleton } from "@/components/ui/skeleton";
import { useSession } from "@/lib/session";

/** Layout for every signed-in page. Anyone without a valid session goes to /auth and comes back afterwards. */
export const Route = createFileRoute("/_app")({ component: AppLayout });

function AppLayout() {
  const { data, isError, isPending } = useSession();
  const navigate = useNavigate();
  const here = useRouterState({ select: (s) => s.location.href });
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const redirected = useRef(false);

  useEffect(() => {
    // Once only: this layout can stay mounted for a moment while the sign-in page opens.
    if (!isError || redirected.current || pathname.startsWith("/auth")) return;
    redirected.current = true;
    navigate({ to: "/auth", search: { next: here }, replace: true });
  }, [isError, navigate, here, pathname]);

  if (!data) {
    return (
      <div className="mx-auto max-w-6xl space-y-4 p-6" aria-busy={isPending}>
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }
  return (
    <AppShell session={data}>
      <Outlet />
    </AppShell>
  );
}

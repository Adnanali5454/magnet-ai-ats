import { createFileRoute, Link } from "@tanstack/react-router";
import { ShieldOff } from "lucide-react";
import { Logo } from "@/components/shell/Logo";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/no-access")({
  validateSearch: (s: Record<string, unknown>): { why?: string } => ({
    why: s.why === "unavailable" ? "unavailable" : undefined,
  }),
  component: NoAccess,
});

function NoAccess() {
  const { why } = Route.useSearch();
  return (
    <div className="flex min-h-screen items-center justify-center px-4 py-10">
      <div className="w-full max-w-md text-center">
        <div className="mb-8 flex justify-center text-primary">
          <Logo markClassName="text-primary" />
        </div>
        <div className="surface-card p-6">
          <ShieldOff className="mx-auto size-8 text-muted-foreground" aria-hidden="true" />
          {why === "unavailable" ? (
            <>
              <h1 className="mt-3 text-2xl">We could not check your access</h1>
              <p className="mt-2 text-sm text-muted-foreground">
                Magnet could not reach HRIS just now. Please try again in a few minutes. If it keeps
                happening, tell the Magnet admin.
              </p>
            </>
          ) : (
            <>
              <h1 className="mt-3 text-2xl">You do not have access to Magnet</h1>
              <p className="mt-2 text-sm text-muted-foreground">
                Magnet is for the hiring team. If you think you should be able to use it, ask HR or
                the Magnet admin to check your access.
              </p>
            </>
          )}
          <Button asChild variant="outline" className="mt-5">
            <Link to="/auth">Back to sign in</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AlertTriangle, LogIn } from "lucide-react";

const ERRORS: Record<string, string> = {
  expired: "That sign-in took too long. Please try again.",
  microsoft_failed: "Microsoft sign-in did not work this time. Please try again.",
  microsoft_not_configured: "Microsoft sign-in is not set up yet.",
};

function MicrosoftMark() {
  return (
    <svg viewBox="0 0 21 21" className="size-4" aria-hidden="true">
      <rect x="1" y="1" width="9" height="9" fill="#f25022" />
      <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
      <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
      <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
    </svg>
  );
}
import { useEffect, useState, type FormEvent } from "react";
import { Logo } from "@/components/shell/Logo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { ROLE_DEFINITIONS, type RoleKey } from "@/lib/roles";
import { SESSION_KEY } from "@/lib/session";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/auth")({
  validateSearch: (s: Record<string, unknown>): { next?: string; error?: string } => ({
    error: typeof s.error === "string" ? s.error.slice(0, 40) : undefined,
    next:
      typeof s.next === "string" && s.next.startsWith("/") && !s.next.startsWith("//")
        ? s.next
        : undefined,
  }),
  component: AuthPage,
});

function AuthPage() {
  const { next, error } = Route.useSearch();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const info = useQuery({
    queryKey: ["login-info"],
    queryFn: () => api<{ devLogin: boolean; microsoft: boolean }>("/login-info"),
  });
  const [email, setEmail] = useState("asha.admin@example.test");
  const [role, setRole] = useState<RoleKey>("magnet_admin");
  // true once React has taken over the page (the form must not submit natively before that; tests wait for it)
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);

  const login = useMutation({
    mutationFn: () => api("/dev-login", { method: "POST", body: { email, role } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: SESSION_KEY });
      navigate({ to: next ?? "/", replace: true });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    login.mutate();
  };

  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="hidden flex-col justify-between bg-sidebar p-10 text-sidebar-foreground lg:flex">
        <Logo />
        <div>
          <p className="font-display text-4xl font-bold leading-tight">Talent sticks.</p>
          <p className="mt-3 max-w-sm text-sidebar-muted">
            Post a job everywhere, pull every applicant into one place, and let people decide fast.
          </p>
        </div>
        <p className="text-xs text-sidebar-muted">Magnet. the company.</p>
      </div>
      <div className="flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-md">
          <div className="mb-8 text-primary lg:hidden">
            <Logo markClassName="text-primary" />
          </div>
          <h1 className="text-3xl">Sign in</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Staff sign in with their Microsoft work account. Candidates use the link in their email.
          </p>

          {error && (
            <p
              role="alert"
              className="mt-4 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm"
            >
              {ERRORS[error] ?? "Something went wrong. Please try again."}
            </p>
          )}

          {info.data?.microsoft ? (
            <Button asChild variant="outline" size="lg" className="mt-6 w-full">
              <a href={`/api/auth/microsoft${next ? `?next=${encodeURIComponent(next)}` : ""}`}>
                <MicrosoftMark /> Sign in with Microsoft
              </a>
            </Button>
          ) : (
            info.data && (
              <div className="surface-card mt-6 p-5 text-sm" data-testid="microsoft-not-set-up">
                <h2 className="text-base">Microsoft sign-in is not set up yet</h2>
                <p className="mt-2 text-muted-foreground">
                  A Magnet admin turns it on by adding the three Microsoft values to the server
                  setup (MS_CLIENT_ID, MS_TENANT_ID, MS_CLIENT_SECRET) and registering{" "}
                  <span className="break-all font-semibold text-foreground">
                    {typeof window === "undefined" ? "" : window.location.origin}
                    /api/auth/callback/microsoft
                  </span>{" "}
                  as the redirect address. Settings, then Sign-in, shows the current status.
                </p>
              </div>
            )
          )}

          {info.data?.devLogin ? (
            <form
              data-ready={ready}
              onSubmit={submit}
              className="surface-card mt-6 space-y-5 p-5"
              aria-labelledby="dev-title"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 id="dev-title" className="text-base">
                  Development sign-in
                </h2>
                <Badge variant="warning">
                  <AlertTriangle className="size-3" /> Dev only
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                This form exists only on your own computer. It cannot be switched on in production.
              </p>
              <label className="block text-sm font-semibold">
                Email
                <Input
                  className="mt-1.5 font-normal"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>
              <fieldset>
                <legend className="text-sm font-semibold">Role</legend>
                <div className="mt-1.5 grid grid-cols-2 gap-2">
                  {ROLE_DEFINITIONS.map((r) => (
                    <label
                      key={r.key}
                      className={cn(
                        "flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-semibold",
                        role === r.key ? "border-primary bg-accent" : "hover:bg-muted",
                      )}
                    >
                      <input
                        type="radio"
                        name="role"
                        className="accent-[var(--primary)]"
                        checked={role === r.key}
                        onChange={() => setRole(r.key)}
                      />
                      {r.name}
                    </label>
                  ))}
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  {ROLE_DEFINITIONS.find((r) => r.key === role)?.description}
                </p>
              </fieldset>
              {login.isError && (
                <p role="alert" className="text-sm text-destructive">
                  {(login.error as Error).message}
                </p>
              )}
              <Button type="submit" className="w-full" disabled={login.isPending}>
                <LogIn /> {login.isPending ? "Signing in..." : "Sign in for development"}
              </Button>
            </form>
          ) : null}
        </div>
      </div>
    </div>
  );
}

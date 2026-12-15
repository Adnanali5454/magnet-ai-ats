/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Eye } from "lucide-react";
import { useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { Builder } from "@/components/assessments/Builder";
import { Invites } from "@/components/assessments/Invites";
import { Results } from "@/components/assessments/Results";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { app } from "@/lib/app-api";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/assessments/$id")({
  validateSearch: (s: Record<string, unknown>) => ({
    tab:
      s.tab === "invites" || s.tab === "results"
        ? (s.tab as "invites" | "results")
        : ("build" as const),
  }),
  component: TestPage,
});

function TestPage() {
  const { id } = Route.useParams();
  const { tab } = Route.useSearch();
  const nav = Route.useNavigate();
  const qc = useQueryClient();
  const { data: session } = useSession();
  const roles = session?.user.roles ?? [];
  const canManage = can(roles, "assessments.manage");
  const a = useQuery({
    queryKey: ["assessments", id],
    queryFn: () => app<any>(`/assessments/${id}`),
  });
  const [preview, setPreview] = useState<any>(null);
  const status = useMutation({
    mutationFn: (s: string) =>
      app(`/assessments/${id}/status`, { method: "POST", body: { status: s } }),
    onSuccess: () => (toast("Done"), qc.invalidateQueries({ queryKey: ["assessments"] })),
    onError: toastError,
  });
  if (a.isPending) return <Skeleton className="h-40" />;
  if (a.isError) return <p role="alert">{(a.error as Error).message}</p>;
  const t = a.data;
  return (
    <div>
      <PageHeader
        title={t.name}
        description={`${t.question_count} question${t.question_count === 1 ? "" : "s"} · ${t.max_points} points`}
        crumbs={[
          { label: "Home", to: "/" },
          { label: "Assessments", to: "/assessments" },
          { label: t.name },
        ]}
        actions={
          <div className="flex items-center gap-2">
            <Badge
              variant={
                t.status === "published" ? "success" : t.status === "draft" ? "warning" : "muted"
              }
            >
              {t.status}
            </Badge>
            {canManage && (
              <>
                <Button
                  variant="outline"
                  onClick={async () => {
                    try {
                      setPreview(await app(`/assessments/${id}/preview`));
                    } catch (e) {
                      toastError(e);
                    }
                  }}
                >
                  <Eye /> Preview
                </Button>
                {t.status !== "published" ? (
                  <Button onClick={() => status.mutate("published")} disabled={status.isPending}>
                    Publish
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    onClick={() => status.mutate("draft")}
                    disabled={status.isPending}
                  >
                    Back to draft
                  </Button>
                )}
                {t.status !== "archived" && (
                  <Button
                    variant="ghost"
                    onClick={() => status.mutate("archived")}
                    disabled={status.isPending}
                  >
                    Archive
                  </Button>
                )}
              </>
            )}
          </div>
        }
      />
      <div role="tablist" aria-label="Test" className="mb-5 flex gap-1 border-b border-border">
        {(
          [
            ["build", "Build"],
            ["invites", "Invites"],
            ["results", "Results"],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            role="tab"
            aria-selected={tab === k}
            className={cn(
              "-mb-px border-b-2 px-4 py-2 text-sm font-semibold",
              tab === k
                ? "border-primary text-primary-text"
                : "border-transparent text-muted-foreground",
            )}
            onClick={() => nav({ search: { tab: k } })}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "build" &&
        (canManage ? (
          <Builder id={id} canAdmin={roles.includes("magnet_admin")} />
        ) : (
          <p className="text-sm text-muted-foreground">You can read this test but not change it.</p>
        ))}
      {tab === "invites" && <Invites assessment={t} canManage={canManage} />}
      {tab === "results" && <Results id={id} />}
      {preview && (
        <Dialog open onOpenChange={() => setPreview(null)}>
          <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
            <DialogTitle>Preview</DialogTitle>
            <DialogDescription>{preview.note}</DialogDescription>
            {preview.sections.map((s: any) => (
              <section key={s.section_id} className="mt-3">
                <h3 className="font-semibold">
                  {s.title}
                  {s.time_limit_min ? ` (${s.time_limit_min} min)` : ""}
                </h3>
                <ol className="mt-1 list-decimal space-y-1 pl-5 text-sm">
                  {s.questions.map((q: any) => (
                    <li key={q.id}>
                      {q.title} <span className="text-muted-foreground">({q.points} pt)</span>
                    </li>
                  ))}
                </ol>
              </section>
            ))}
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

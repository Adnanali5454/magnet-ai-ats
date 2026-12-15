import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { ListChecks } from "lucide-react";
import { toastError } from "@/components/ats/toast";
import { when } from "@/components/ats/ui";
import { EmptyState } from "@/components/shell/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { app } from "@/lib/app-api";
import type { TaskRow } from "@/lib/ats-types";

export const Route = createFileRoute("/_app/tasks")({ component: TasksPage });

function TasksPage() {
  const qc = useQueryClient();
  const tasks = useQuery({
    queryKey: ["tasks"],
    queryFn: () => app<TaskRow[]>("/tasks?status=open&mine=true"),
  });
  const done = useMutation({
    mutationFn: (id: string) => app(`/tasks/${id}/complete`, { method: "POST", body: {} }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["tasks"] });
      qc.invalidateQueries({ queryKey: ["home"] });
    },
    onError: toastError,
  });
  const list = tasks.data ?? [];
  return (
    <>
      <PageHeader
        title="My tasks"
        description="Your to-dos, and nudges when a candidate has waited too long."
      />
      {tasks.isPending ? (
        <Skeleton className="h-24" />
      ) : list.length === 0 ? (
        <EmptyState
          icon={ListChecks}
          title="Nothing to do"
          feature="tasks"
          description="Tasks you add on a candidate, and nudges from stage time limits, land here."
        />
      ) : (
        <ul className="space-y-2">
          {list.map((t) => (
            <li key={t.id} className="surface-card flex items-start gap-3 px-4 py-3">
              <input
                type="checkbox"
                aria-label={`Mark done: ${t.title}`}
                onChange={() => done.mutate(t.id)}
                className="mt-1 size-4 accent-[var(--primary)]"
              />
              <div className="min-w-0 flex-1 text-sm">
                <p className="font-semibold">{t.title}</p>
                <p className="text-xs text-muted-foreground">
                  {t.due_at ? `Due ${when(t.due_at)}` : "No due date"}
                  {t.candidate_id && (
                    <>
                      {" "}
                      ·{" "}
                      <Link
                        to="/candidates/$candidateId"
                        params={{ candidateId: t.candidate_id }}
                        className="underline"
                      >
                        {(t as { candidate_name?: string }).candidate_name ?? "Open candidate"}
                      </Link>
                    </>
                  )}
                </p>
              </div>
              {t.kind === "sla_nudge" && <Badge variant="warning">Waiting too long</Badge>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

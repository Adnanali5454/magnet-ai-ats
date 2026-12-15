/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { ClipboardCheck, Plus } from "lucide-react";
import { useState } from "react";
import { Field, Select } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { QuestionBank } from "@/components/assessments/QuestionBank";
import { EmptyState } from "@/components/shell/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { app, appPage } from "@/lib/app-api";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/assessments/")({
  validateSearch: (s: Record<string, unknown>) => ({
    tab: s.tab === "bank" ? ("bank" as const) : ("tests" as const),
  }),
  component: AssessmentsPage,
});

function AssessmentsPage() {
  const { tab } = Route.useSearch();
  const nav = useNavigate();
  const { data: session } = useSession();
  const roles = session?.user.roles ?? [];
  const canManage = can(roles, "assessments.manage");
  const [creating, setCreating] = useState(false);
  return (
    <div>
      <PageHeader
        title="Assessments"
        description="Build tests from your question bank, send them to candidates and read the results. A person always decides."
        actions={
          canManage && (
            <Button onClick={() => setCreating(true)}>
              <Plus /> New test
            </Button>
          )
        }
      />
      <div
        role="tablist"
        aria-label="Assessments"
        className="mb-5 flex gap-1 border-b border-border"
      >
        {(
          [
            ["tests", "Tests"],
            ["bank", "Question bank"],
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
            onClick={() => nav({ to: "/assessments", search: { tab: k } })}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "bank" ? (
        <QuestionBank canManage={canManage} canApprove={canManage} />
      ) : (
        <Tests canManage={canManage} onNew={() => setCreating(true)} />
      )}
      {creating && <NewTest onClose={() => setCreating(false)} />}
    </div>
  );
}

function Tests({ canManage, onNew }: { canManage: boolean; onNew(): void }) {
  const list = useQuery({
    queryKey: ["assessments", "list"],
    queryFn: () => app<{ assessments: any[] }>("/assessments"),
  });
  if (list.isPending) return <Skeleton className="h-40" />;
  if (list.isError) return <p role="alert">{(list.error as Error).message}</p>;
  const rows = list.data.assessments;
  if (!rows.length)
    return (
      <EmptyState
        icon={ClipboardCheck}
        title="No tests yet"
        feature="assessments"
        description="Make a test from questions in your bank, tie it to a job and a stage, and send it to candidates."
        bullets={[
          "Multiple choice, situational, written, coding, design and take-home questions",
          "Timers, random draws and a pass mark",
          "AI suggests grades; you confirm them",
        ]}
        action={canManage ? <Button onClick={onNew}>New test</Button> : undefined}
      />
    );
  return (
    <ul className="divide-y divide-border rounded-xl border border-border bg-card">
      {rows.map((a) => (
        <li key={a.id}>
          <Link
            to="/assessments/$id"
            params={{ id: a.id }}
            search={{ tab: "build" }}
            className="flex flex-wrap items-center gap-3 p-4 hover:bg-accent/40"
          >
            <span className="min-w-48 flex-1 font-semibold">{a.name}</span>
            <Badge
              variant={
                a.status === "published" ? "success" : a.status === "draft" ? "warning" : "muted"
              }
            >
              {a.status}
            </Badge>
            <span className="text-sm text-muted-foreground">
              {a.invited} invited · {a.completed} finished
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function NewTest({ onClose }: { onClose(): void }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [jobId, setJobId] = useState("");
  const [mode, setMode] = useState("timed");
  const jobs = useQuery({ queryKey: ["jobs", "pick"], queryFn: () => appPage<any>("/jobs") });
  const create = useMutation({
    mutationFn: () =>
      app<any>("/assessments", { method: "POST", body: { name, job_id: jobId || null, mode } }),
    onSuccess: (a) => {
      toast("Test created");
      void qc.invalidateQueries({ queryKey: ["assessments"] });
      nav({ to: "/assessments/$id", params: { id: a.id }, search: { tab: "build" } });
    },
    onError: toastError,
  });
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-md">
        <DialogTitle>New test</DialogTitle>
        <DialogDescription>You will add sections and questions next.</DialogDescription>
        <div className="mt-3 space-y-3">
          <Field label="Name">
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Backend screening test"
            />
          </Field>
          <Field label="Job (optional)">
            <Select value={jobId} onChange={(e) => setJobId(e.target.value)}>
              <option value="">Not tied to a job</option>
              {(jobs.data?.data ?? []).map((j: any) => (
                <option key={j.id} value={j.id}>
                  {j.title}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Kind">
            <Select value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="timed">Timed test</option>
              <option value="take_home">Take-home</option>
            </Select>
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={name.trim().length < 2 || create.isPending}
              onClick={() => create.mutate()}
            >
              Create
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

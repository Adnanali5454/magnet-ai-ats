import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Check, ClipboardCheck, Plus, X } from "lucide-react";
import { useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { Field, Select, dateOnly, money, statusVariant } from "@/components/ats/ui";
import { EmptyState } from "@/components/shell/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { app, appPage } from "@/lib/app-api";
import { REQUISITION_REASONS, URGENCIES, labelOf } from "@/lib/ats";
import type { Requisition } from "@/lib/ats-types";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/requisitions")({ component: RequisitionsPage });

const TABS = [
  ["", "All"],
  ["pending_approval", "Waiting"],
  ["approved", "Approved"],
  ["rejected", "Rejected"],
  ["draft", "Drafts"],
] as const;

function RequisitionsPage() {
  const { data: session } = useSession();
  const roles = session?.user.roles ?? [];
  const me = session?.user.id;
  const qc = useQueryClient();
  const [tab, setTab] = useState("");
  const [creating, setCreating] = useState(false);
  const [deciding, setDeciding] = useState<{
    r: Requisition;
    decision: "approve" | "reject";
  } | null>(null);
  const [comment, setComment] = useState("");
  const list = useQuery({
    queryKey: ["requisitions", tab],
    queryFn: () => appPage<Requisition>(`/requisitions${tab ? `?status=${tab}` : ""}`),
  });
  const decide = useMutation({
    mutationFn: (v: { id: string; decision: string; comment: string }) =>
      app(`/requisitions/${v.id}/decision`, {
        method: "POST",
        body: { decision: v.decision, comment: v.comment || undefined },
      }),
    onSuccess: () => {
      toast("Saved");
      setDeciding(null);
      setComment("");
      qc.invalidateQueries({ queryKey: ["requisitions"] });
      qc.invalidateQueries({ queryKey: ["home"] });
    },
    onError: toastError,
  });
  const submit = useMutation({
    mutationFn: (id: string) => app(`/requisitions/${id}/submit`, { method: "POST", body: {} }),
    onSuccess: () => {
      toast("Sent for approval");
      qc.invalidateQueries({ queryKey: ["requisitions"] });
    },
    onError: toastError,
  });
  const canCreate = can(roles, "requisitions.create");
  const canApprove = can(roles, "requisitions.approve");
  const rows = list.data?.data ?? [];

  const mayDecide = (r: Requisition) => {
    if (!canApprove || r.status !== "pending_approval" || r.requested_by === me) return false;
    const step = r.approvals?.find((a) => a.step === r.current_step);
    if (!step) return false;
    if (step.approver_user_id)
      return step.approver_user_id === me || roles.includes("magnet_admin");
    return roles.includes(step.role as never) || roles.includes("magnet_admin");
  };

  return (
    <>
      <PageHeader
        title="Requisitions"
        description="Ask to open a role and follow it through approval."
        actions={
          canCreate && (
            <Button onClick={() => setCreating(true)}>
              <Plus /> New requisition
            </Button>
          )
        }
      />
      <div
        role="tablist"
        aria-label="Status"
        className="mb-4 flex flex-wrap gap-1 rounded-xl bg-muted p-1 sm:w-fit"
      >
        {TABS.map(([k, label]) => (
          <button
            key={k}
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={cn(
              "rounded-lg px-3 py-1.5 text-sm font-semibold",
              tab === k ? "bg-card shadow-sm" : "text-muted-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {list.isPending ? (
        <Skeleton className="h-32 w-full" />
      ) : list.isError ? (
        <p className="surface-card p-6 text-sm" role="alert">
          We could not load requisitions. {(list.error as Error).message}
        </p>
      ) : rows.length === 0 ? (
        <EmptyState
          icon={ClipboardCheck}
          title="No requisitions here"
          feature="requisitions"
          description="A requisition says what role you need, why, and the budget. It goes to your manager, your department head and HR before a job opens."
          action={
            canCreate ? (
              <Button onClick={() => setCreating(true)}>
                <Plus /> New requisition
              </Button>
            ) : undefined
          }
        />
      ) : (
        <ul className="space-y-3">
          {rows.map((r) => (
            <li key={r.id} className="surface-card p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-display text-base font-bold">{r.title}</span>
                    <Badge variant={statusVariant(r.status)}>{labelOf(r.status)}</Badge>
                    {r.urgency !== "normal" && (
                      <Badge variant={r.urgency === "low" ? "muted" : "pole"}>
                        {labelOf(r.urgency)} urgency
                      </Badge>
                    )}
                  </div>
                  <p className="mt-0.5 text-sm text-muted-foreground">
                    {r.code} · {r.department}
                    {r.designation ? ` · ${r.designation}` : ""} · {r.headcount}{" "}
                    {r.headcount === 1 ? "person" : "people"} · {labelOf(r.reason)}
                    {r.budget_max != null
                      ? ` · up to ${money(r.budget_max, r.budget_currency)}`
                      : ""}
                  </p>
                </div>
                <div className="flex gap-2">
                  {r.status === "draft" || r.status === "rejected"
                    ? r.requested_by === me && (
                        <Button size="sm" variant="outline" onClick={() => submit.mutate(r.id)}>
                          Send for approval
                        </Button>
                      )
                    : null}
                  {mayDecide(r) && (
                    <>
                      <Button size="sm" onClick={() => setDeciding({ r, decision: "approve" })}>
                        <Check /> Approve
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setDeciding({ r, decision: "reject" })}
                      >
                        <X /> Reject
                      </Button>
                    </>
                  )}
                </div>
              </div>
              {r.approvals && r.approvals.length > 0 && (
                <ol className="mt-3 flex flex-wrap gap-2" aria-label="Approval steps">
                  {r.approvals.map((a) => (
                    <li
                      key={a.step}
                      className={cn(
                        "rounded-lg border px-3 py-1.5 text-xs",
                        a.status === "approved"
                          ? "border-success/50 bg-success/10"
                          : a.status === "rejected"
                            ? "border-pole/50 bg-pole/10"
                            : a.step === r.current_step && r.status === "pending_approval"
                              ? "border-primary bg-accent/50"
                              : "border-border",
                      )}
                    >
                      <span className="font-semibold">{a.label}</span> ·{" "}
                      {a.status === "pending"
                        ? a.step === r.current_step && r.status === "pending_approval"
                          ? "waiting"
                          : "later"
                        : a.status}
                      {a.decided_at && ` · ${dateOnly(a.decided_at)}`}
                      {a.comment && (
                        <span className="block text-muted-foreground">{a.comment}</span>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </li>
          ))}
        </ul>
      )}
      {canCreate && <NewRequisition open={creating} onOpenChange={setCreating} />}
      {deciding && (
        <Dialog open onOpenChange={(v) => !v && setDeciding(null)}>
          <DialogContent>
            <DialogTitle className="text-lg">
              {deciding.decision === "approve" ? "Approve" : "Reject"} {deciding.r.title}
            </DialogTitle>
            <DialogDescription className="mt-1 text-sm text-muted-foreground">
              {deciding.decision === "reject"
                ? "Say why, so the requester can fix it."
                : "Add a comment if you like."}
            </DialogDescription>
            <form
              className="mt-4 space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                decide.mutate({ id: deciding.r.id, decision: deciding.decision, comment });
              }}
            >
              <Input
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="Comment"
                aria-label="Comment"
                autoFocus
                required={deciding.decision === "reject"}
              />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => setDeciding(null)}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant={deciding.decision === "reject" ? "pole" : "default"}
                  disabled={decide.isPending}
                >
                  {deciding.decision === "approve" ? "Approve" : "Reject"}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

function NewRequisition({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const qc = useQueryClient();
  const org = useQuery({
    queryKey: ["org-options"],
    queryFn: () =>
      app<{ departments: string[]; designations: string[]; grades: string[] }>("/org-options"),
    enabled: open,
  });
  const [f, setF] = useState({
    title: "",
    department: "",
    designation: "",
    headcount: "1",
    budgetMin: "",
    budgetMax: "",
    reason: "new_role",
    reasonNote: "",
    urgency: "normal",
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF((s) => ({ ...s, [k]: e.target.value }));
  const create = useMutation({
    mutationFn: () =>
      app("/requisitions", {
        method: "POST",
        body: {
          title: f.title.trim(),
          department: f.department.trim(),
          designation: f.designation || undefined,
          headcount: Number(f.headcount) || 1,
          budgetMin: f.budgetMin ? Number(f.budgetMin) : undefined,
          budgetMax: f.budgetMax ? Number(f.budgetMax) : undefined,
          reason: f.reason,
          reasonNote: f.reasonNote || undefined,
          urgency: f.urgency,
          submit: true,
        },
      }),
    onSuccess: () => {
      toast("Sent for approval");
      onOpenChange(false);
      qc.invalidateQueries({ queryKey: ["requisitions"] });
    },
    onError: toastError,
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] overflow-y-auto">
        <DialogTitle className="text-lg">New requisition</DialogTitle>
        <DialogDescription className="mt-1 text-sm text-muted-foreground">
          It goes to your manager, your department head and HR in turn.
        </DialogDescription>
        <form
          className="mt-4 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <Field label="Role title">
            <Input value={f.title} onChange={set("title")} required autoFocus />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Department">
              <Input list="req-depts" value={f.department} onChange={set("department")} required />
              <datalist id="req-depts">
                {org.data?.departments.map((d) => (
                  <option key={d} value={d} />
                ))}
              </datalist>
            </Field>
            <Field label="Designation">
              <Input list="req-desigs" value={f.designation} onChange={set("designation")} />
              <datalist id="req-desigs">
                {org.data?.designations.map((d) => (
                  <option key={d} value={d} />
                ))}
              </datalist>
            </Field>
            <Field label="People needed">
              <Input type="number" min={1} value={f.headcount} onChange={set("headcount")} />
            </Field>
            <Field label="How urgent">
              <Select value={f.urgency} onChange={set("urgency")}>
                {URGENCIES.map((u) => (
                  <option key={u} value={u}>
                    {labelOf(u)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Budget from (per year)">
              <Input type="number" min={0} value={f.budgetMin} onChange={set("budgetMin")} />
            </Field>
            <Field label="Budget to (per year)">
              <Input type="number" min={0} value={f.budgetMax} onChange={set("budgetMax")} />
            </Field>
          </div>
          <Field label="Why">
            <Select value={f.reason} onChange={set("reason")}>
              {REQUISITION_REASONS.map((u) => (
                <option key={u} value={u}>
                  {labelOf(u)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Details">
            <Input value={f.reasonNote} onChange={set("reasonNote")} />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={create.isPending || f.title.trim().length < 2 || !f.department.trim()}
            >
              Send for approval
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

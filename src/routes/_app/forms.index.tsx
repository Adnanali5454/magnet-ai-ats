/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { FileText, Plus, Sparkles } from "lucide-react";
import { useState } from "react";
import { Field, Select } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { EmptyState } from "@/components/shell/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { app } from "@/lib/app-api";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";

export const Route = createFileRoute("/_app/forms/")({ component: FormsPage });

const tone = (s: string) => (s === "published" ? "success" : s === "draft" ? "warning" : "muted");

function FormsPage() {
  const { data: session } = useSession();
  const canManage = can(session?.user.roles ?? [], "forms.manage");
  const [dlg, setDlg] = useState<"new" | "ai" | null>(null);
  const list = useQuery({
    queryKey: ["forms", "list"],
    queryFn: () => app<{ forms: any[] }>("/forms"),
  });
  return (
    <div>
      <PageHeader
        title="Forms"
        description="Candidate forms that feel like a conversation: one question at a time, logic, scoring and partial answers. Every answer is saved as the person types."
        actions={
          canManage && (
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setDlg("ai")}>
                <Sparkles /> Describe a form
              </Button>
              <Button onClick={() => setDlg("new")}>
                <Plus /> New form
              </Button>
            </div>
          )
        }
      />
      {list.isPending ? (
        <Skeleton className="h-40" />
      ) : list.isError ? (
        <p role="alert">{(list.error as Error).message}</p>
      ) : !list.data.forms.length ? (
        <EmptyState
          icon={FileText}
          title="No forms yet"
          feature="forms"
          description="Start from a template (job application, campus drive, walk-in, referral, feedback survey) or describe the form you want."
          bullets={[
            "Logic, hidden fields and scoring",
            "Share by link, QR code or embed",
            "A person decides: knock-outs only flag",
          ]}
          action={canManage ? <Button onClick={() => setDlg("new")}>New form</Button> : undefined}
        />
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-card">
          {list.data.forms.map((f) => (
            <li key={f.id}>
              <Link
                to="/forms/$formId"
                params={{ formId: f.id }}
                search={{ tab: "build" }}
                className="flex flex-wrap items-center gap-3 p-4 hover:bg-accent/40"
              >
                <span className="min-w-48 flex-1 font-semibold">{f.name}</span>
                {f.ai_drafted && !f.reviewed && (
                  <Badge variant="warning">AI draft: review needed</Badge>
                )}
                <Badge variant={tone(f.status) as any}>{f.status}</Badge>
                <span className="text-sm text-muted-foreground">
                  {f.responses.completed} done · {f.responses.started} started
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {dlg === "new" && <NewForm onClose={() => setDlg(null)} />}
      {dlg === "ai" && <AiForm onClose={() => setDlg(null)} />}
    </div>
  );
}

function useJobs() {
  return useQuery({
    queryKey: ["forms", "jobs"],
    queryFn: () => app<{ id: string; title: string }[]>("/jobs?status=open"),
  });
}

function NewForm({ onClose }: { onClose(): void }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const tpls = useQuery({
    queryKey: ["forms", "templates"],
    queryFn: () => app<{ templates: any[] }>("/forms/templates"),
  });
  const jobs = useJobs();
  const [name, setName] = useState("");
  const [tpl, setTpl] = useState("job_application");
  const [jobId, setJobId] = useState("");
  const cur = tpls.data?.templates.find((t) => t.key === tpl);
  const make = useMutation({
    mutationFn: () =>
      app<any>("/forms", { method: "POST", body: { name, template: tpl, job_id: jobId || null } }),
    onSuccess: (f) => {
      void qc.invalidateQueries({ queryKey: ["forms"] });
      toast("Form created as a draft");
      void nav({ to: "/forms/$formId", params: { formId: f.id }, search: { tab: "build" } });
    },
    onError: toastError,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogTitle>New form</DialogTitle>
        <DialogDescription>
          Pick a template. You can change every question afterwards.
        </DialogDescription>
        <div className="space-y-4">
          <Field label="Name">
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Backend Engineer application"
            />
          </Field>
          <Field label="Template">
            <Select value={tpl} onChange={(e) => setTpl(e.target.value)}>
              {tpls.data?.templates.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.name}
                </option>
              ))}
            </Select>
          </Field>
          {cur && <p className="text-sm text-muted-foreground">{cur.description}</p>}
          <Field label="Link to a job (optional)">
            <Select value={jobId} onChange={(e) => setJobId(e.target.value)}>
              <option value="">No job</option>
              {jobs.data?.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.title}
                </option>
              ))}
            </Select>
          </Field>
          <Button disabled={name.trim().length < 2 || make.isPending} onClick={() => make.mutate()}>
            Create form
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function AiForm({ onClose }: { onClose(): void }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const jobs = useJobs();
  const [text, setText] = useState("");
  const [jobId, setJobId] = useState("");
  const make = useMutation({
    mutationFn: () =>
      app<any>("/forms/ai/draft", {
        method: "POST",
        body: { description: text, job_id: jobId || undefined },
      }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["forms"] });
      toast("Draft ready. Read it, then confirm your review before publishing.");
      void nav({ to: "/forms/$formId", params: { formId: r.form.id }, search: { tab: "build" } });
    },
    onError: toastError,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogTitle>Describe the form you want</DialogTitle>
        <DialogDescription>
          AI makes a first draft. You read and edit it, and confirm your review before it can go
          live.
        </DialogDescription>
        <div className="space-y-4">
          <Field label="What should it ask?">
            <textarea
              className="min-h-28 w-full rounded-lg border border-border bg-card p-3 text-sm"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="An application form for a sales intern: resume, city, notice period, why they want the role, and consent."
            />
          </Field>
          <Field label="Job (optional)">
            <Select value={jobId} onChange={(e) => setJobId(e.target.value)}>
              <option value="">No job</option>
              {jobs.data?.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.title}
                </option>
              ))}
            </Select>
          </Field>
          <Button disabled={text.trim().length < 3 || make.isPending} onClick={() => make.mutate()}>
            {make.isPending ? "Drafting" : "Draft the form"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

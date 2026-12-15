/* eslint-disable @typescript-eslint/no-explicit-any */
/** The question bank: filter, add, change, archive, import and export, and AI drafts that wait for a person to approve them. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Download, FileUp, Plus, Sparkles } from "lucide-react";
import { useState } from "react";
import { Select } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { EmptyState } from "@/components/shell/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { app, appPage, qs } from "@/lib/app-api";
import { QUESTION_TYPES, TYPE_LABELS, type QuestionType } from "@/lib/assessments";
import { QuestionEditor } from "./QuestionEditor";
import { ClipboardList } from "lucide-react";

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function QuestionBank({
  canManage,
  canApprove,
}: {
  canManage: boolean;
  canApprove: boolean;
}) {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [type, setType] = useState("");
  const [tag, setTag] = useState("");
  const [difficulty, setDifficulty] = useState("");
  const [status, setStatus] = useState("active");
  const [editing, setEditing] = useState<any>(null);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const list = useQuery({
    queryKey: ["assessments", "questions", q, type, tag, difficulty, status],
    queryFn: () =>
      app<{ data: any[]; total: number }>(
        `/assessments/questions${qs({ q, type, tag, difficulty, status, limit: 100 })}`,
      ),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["assessments", "questions"] });
  const approve = useMutation({
    mutationFn: (id: string) =>
      app(`/assessments/questions/${id}/approve`, { method: "POST", body: {} }),
    onSuccess: () => (toast("Question approved"), refresh()),
    onError: toastError,
  });
  const archive = useMutation({
    mutationFn: (v: { id: string; status: string }) =>
      app(`/assessments/questions/${v.id}`, { method: "PATCH", body: { status: v.status } }),
    onSuccess: () => (toast("Done"), refresh()),
    onError: toastError,
  });
  async function exportAs(format: "json" | "csv") {
    try {
      const r = await app<any>(
        `/assessments/questions/export${qs({ format, type, tag, difficulty, status })}`,
      );
      if (format === "csv") download("questions.csv", r.csv, "text/csv");
      else
        download(
          "questions.json",
          JSON.stringify({ questions: r.questions }, null, 2),
          "application/json",
        );
      toast(
        `Exported ${r.count} question${r.count === 1 ? "" : "s"}${r.skipped ? ` (${r.skipped} types need JSON)` : ""}`,
      );
    } catch (e) {
      toastError(e);
    }
  }
  const rows = list.data?.data ?? [];
  return (
    <section aria-label="Question bank" className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-sm">
          <span className="sr-only">Search</span>
          <Input
            className="w-56"
            placeholder="Search by title"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
        <Select
          aria-label="Type"
          className="w-52"
          value={type}
          onChange={(e) => setType(e.target.value)}
        >
          <option value="">All types</option>
          {QUESTION_TYPES.map((t) => (
            <option key={t} value={t}>
              {TYPE_LABELS[t]}
            </option>
          ))}
        </Select>
        <Input
          aria-label="Tag"
          className="w-32"
          placeholder="Tag"
          value={tag}
          onChange={(e) => setTag(e.target.value)}
        />
        <Select
          aria-label="Difficulty"
          className="w-36"
          value={difficulty}
          onChange={(e) => setDifficulty(e.target.value)}
        >
          <option value="">Any difficulty</option>
          <option value="easy">Easy</option>
          <option value="medium">Medium</option>
          <option value="hard">Hard</option>
        </Select>
        <Select
          aria-label="Status"
          className="w-40"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="active">In use</option>
          <option value="draft">AI drafts to approve</option>
          <option value="archived">Archived</option>
        </Select>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => exportAs("csv")}>
            <Download /> CSV
          </Button>
          <Button variant="outline" size="sm" onClick={() => exportAs("json")}>
            <Download /> JSON
          </Button>
          {canManage && (
            <>
              <Button variant="outline" size="sm" onClick={() => setImporting(true)}>
                <FileUp /> Import
              </Button>
              <Button variant="outline" size="sm" onClick={() => setDrafting(true)}>
                <Sparkles /> Draft with AI
              </Button>
              <Button size="sm" onClick={() => setAdding(true)}>
                <Plus /> New question
              </Button>
            </>
          )}
        </div>
      </div>
      {list.isPending ? (
        <Skeleton className="h-40" />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={ClipboardList}
          title={status === "draft" ? "No AI drafts waiting" : "No questions yet"}
          feature="assessments"
          description="Add questions one by one, import a spreadsheet, or let AI draft some from a job's rubric. A person approves every AI draft."
        />
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-card">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 p-3">
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{r.title}</p>
                <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <Badge variant="muted">{TYPE_LABELS[r.type as QuestionType]}</Badge>
                  <Badge
                    variant={
                      r.difficulty === "hard"
                        ? "pole"
                        : r.difficulty === "easy"
                          ? "success"
                          : "warning"
                    }
                  >
                    {r.difficulty}
                  </Badge>
                  {r.ai_drafted && <Badge>AI draft</Badge>}
                  {(r.tags ?? []).map((t: string) => (
                    <span key={t}>#{t}</span>
                  ))}
                  <span>v{r.version}</span>
                </p>
              </div>
              {canApprove && r.status === "draft" && (
                <Button size="sm" onClick={() => approve.mutate(r.id)} disabled={approve.isPending}>
                  <Check /> Approve
                </Button>
              )}
              {canManage && (
                <>
                  <Button size="sm" variant="outline" onClick={() => setEditing(r)}>
                    Change
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      archive.mutate({
                        id: r.id,
                        status: r.status === "archived" ? "active" : "archived",
                      })
                    }
                  >
                    {r.status === "archived" ? "Restore" : "Archive"}
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {adding && <QuestionEditor open onOpenChange={setAdding} />}
      {editing && <QuestionEditor open onOpenChange={() => setEditing(null)} question={editing} />}
      {importing && <ImportDialog onClose={() => setImporting(false)} onDone={refresh} />}
      {drafting && (
        <DraftDialog
          onClose={() => setDrafting(false)}
          onDone={() => (setStatus("draft"), refresh())}
        />
      )}
    </section>
  );
}

function ImportDialog({ onClose, onDone }: { onClose(): void; onDone(): void }) {
  const [text, setText] = useState("");
  const [json, setJson] = useState(false);
  const [res, setRes] = useState<any>(null);
  const run = useMutation({
    mutationFn: (dry: boolean) => {
      const body: any = { dry_run: dry };
      if (json) body.questions = JSON.parse(text).questions;
      else body.csv = text;
      return app<any>("/assessments/questions/import", { method: "POST", body });
    },
    onSuccess: (r, dry) => {
      setRes(r);
      if (!dry) {
        toast(`Imported ${r.created} question${r.created === 1 ? "" : "s"}`);
        onDone();
        if (!r.errors) onClose();
      }
    },
    onError: toastError,
  });
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogTitle>Import questions</DialogTitle>
        <DialogDescription>
          CSV columns: type, title, prompt, options (a|b|c), correct (A or A|C), scores
          (situational, like 100|50|0), accepted, rubric (label:points|label:points), passage, tags
          (a|b), difficulty. Coding questions come in as JSON exported from another bank.
        </DialogDescription>
        <div className="mt-3 space-y-3">
          <div className="flex items-center gap-3 text-sm">
            <label className="flex items-center gap-1">
              <input type="radio" checked={!json} onChange={() => setJson(false)} /> CSV
            </label>
            <label className="flex items-center gap-1">
              <input type="radio" checked={json} onChange={() => setJson(true)} /> JSON
            </label>
            <input
              type="file"
              accept=".csv,.json,text/csv,application/json"
              aria-label="Choose a file"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) {
                  setText(await f.text());
                  setJson(f.name.endsWith(".json"));
                }
              }}
            />
          </div>
          <textarea
            className="h-48 w-full rounded-lg border border-input bg-card p-2 font-mono text-xs"
            aria-label="File contents"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          {res && (
            <div role="status" className="rounded-lg bg-muted p-3 text-sm">
              <p className="font-semibold">
                {res.ok} of {res.rows} rows are fine
                {res.dry_run ? " (check only, nothing saved yet)" : ""}.
              </p>
              <ul className="mt-1 max-h-32 overflow-auto">
                {res.results
                  .filter((r: any) => !r.ok)
                  .map((r: any) => (
                    <li key={r.row}>
                      Row {r.row}: {r.error}
                    </li>
                  ))}
              </ul>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              onClick={() => run.mutate(true)}
              disabled={!text.trim() || run.isPending}
            >
              Check
            </Button>
            <Button onClick={() => run.mutate(false)} disabled={!text.trim() || run.isPending}>
              Import the good rows
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function DraftDialog({ onClose, onDone }: { onClose(): void; onDone(): void }) {
  const [jobId, setJobId] = useState("");
  const [count, setCount] = useState(5);
  const [types, setTypes] = useState<string[]>(["mcq_single"]);
  const [difficulty, setDifficulty] = useState("medium");
  const jobs = useQuery({ queryKey: ["jobs", "pick"], queryFn: () => appPage<any>("/jobs") });
  const jobList: any[] = jobs.data?.data ?? [];
  const go = useMutation({
    mutationFn: () =>
      app<any>(`/jobs/${jobId}/assessments/draft-questions`, {
        method: "POST",
        body: { count, types, difficulty },
      }),
    onSuccess: (r) => {
      toast(`${r.drafted} draft${r.drafted === 1 ? "" : "s"} saved. Approve the ones you like.`);
      onDone();
      onClose();
    },
    onError: toastError,
  });
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-lg">
        <DialogTitle>Draft questions with AI</DialogTitle>
        <DialogDescription>
          AI writes drafts from the job's approved rubric. Nothing is used in a test until a person
          approves it.
        </DialogDescription>
        <div className="mt-3 space-y-3">
          <label className="block text-sm font-semibold">
            Job
            <Select className="mt-1" value={jobId} onChange={(e) => setJobId(e.target.value)}>
              <option value="">Choose a job</option>
              {jobList.map((j: any) => (
                <option key={j.id} value={j.id}>
                  {j.title}
                </option>
              ))}
            </Select>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-sm font-semibold">
              How many
              <Input
                className="mt-1"
                type="number"
                min={1}
                max={10}
                value={count}
                onChange={(e) => setCount(Number(e.target.value))}
              />
            </label>
            <label className="block text-sm font-semibold">
              Difficulty
              <Select
                className="mt-1"
                value={difficulty}
                onChange={(e) => setDifficulty(e.target.value)}
              >
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </Select>
            </label>
          </div>
          <fieldset>
            <legend className="text-sm font-semibold">Types</legend>
            <div className="mt-1 flex flex-wrap gap-2">
              {(
                ["mcq_single", "mcq_multiple", "short_answer", "long_answer", "case_study"] as const
              ).map((t) => (
                <label
                  key={t}
                  className="flex items-center gap-1 rounded-lg border border-input px-2 py-1 text-sm"
                >
                  <input
                    type="checkbox"
                    checked={types.includes(t)}
                    onChange={(e) =>
                      setTypes(e.target.checked ? [...types, t] : types.filter((x) => x !== t))
                    }
                  />
                  {TYPE_LABELS[t]}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={!jobId || !types.length || go.isPending} onClick={() => go.mutate()}>
              {go.isPending ? "Drafting..." : "Draft questions"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

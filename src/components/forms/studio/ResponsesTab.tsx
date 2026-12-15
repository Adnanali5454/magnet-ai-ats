/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { app } from "@/lib/app-api";
import { allQuestions } from "@/lib/forms/logic";
import { OPEN_TEXT_TYPES, type FormDefinition } from "@/lib/forms/types";

export function ResponsesTab({
  formId,
  def,
  canManage,
}: {
  formId: string;
  def: FormDefinition;
  canManage: boolean;
}) {
  const qc = useQueryClient();
  const [status, setStatus] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [sumQ, setSumQ] = useState("");
  const list = useQuery({
    queryKey: ["forms", formId, "responses", status],
    queryFn: () =>
      app<{ responses: any[] }>(`/forms/${formId}/responses${status ? `?status=${status}` : ""}`),
  });
  const one = useQuery({
    queryKey: ["forms", formId, "response", open],
    enabled: !!open,
    queryFn: () => app<any>(`/forms/${formId}/responses/${open}`),
  });
  const summary = useMutation({
    mutationFn: (question_id: string) =>
      app<any>(`/forms/${formId}/ai/summary`, { method: "POST", body: { question_id } }),
    onError: toastError,
  });
  const del = useMutation({
    mutationFn: (id: string) =>
      app(`/forms/${formId}/responses/${id}/delete`, { method: "POST", body: {} }),
    onSuccess: () => {
      setOpen(null);
      toast("Deleted");
      void qc.invalidateQueries({ queryKey: ["forms", formId] });
    },
    onError: toastError,
  });
  const exportCsv = async () => {
    const r = await app<{ csv: string; filename: string }>(`/forms/${formId}/responses/export`);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([r.csv], { type: "text/csv" }));
    a.download = r.filename;
    a.click();
  };
  const text = allQuestions(def).filter((q) => OPEN_TEXT_TYPES.includes(q.type));
  const file = async (fid: string) => {
    const r = await app<{ url: string }>(`/forms/${formId}/files/${fid}`);
    window.open(r.url, "_blank", "noopener");
  };
  if (list.isError) return <p role="alert">{(list.error as Error).message}</p>;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <select
          aria-label="Status"
          className="h-9 rounded-lg border border-border bg-card px-2 text-sm"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">All</option>
          <option value="completed">Finished</option>
          <option value="partial">Unfinished</option>
          <option value="spam">Spam</option>
          <option value="review">Needs a look</option>
        </select>
        <Button variant="outline" size="sm" onClick={exportCsv}>
          Export CSV
        </Button>
        {text.length > 0 && (
          <>
            <select
              aria-label="Question to summarise"
              className="h-9 rounded-lg border border-border bg-card px-2 text-sm"
              value={sumQ}
              onChange={(e) => setSumQ(e.target.value)}
            >
              <option value="">AI summary of an open answer...</option>
              {text.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.title.slice(0, 50)}
                </option>
              ))}
            </select>
            <Button
              size="sm"
              disabled={!sumQ || summary.isPending}
              onClick={() => summary.mutate(sumQ)}
            >
              Summarise
            </Button>
          </>
        )}
      </div>
      {summary.data && (
        <div className="rounded-xl border border-border bg-card p-4 text-sm">
          <p className="font-semibold">
            {summary.data.summary}{" "}
            <span className="font-normal text-muted-foreground">
              ({summary.data.model?.mock ? "Mock AI" : summary.data.model?.model},{" "}
              {summary.data.answers} answers)
            </span>
          </p>
          <ul className="mt-2 list-disc pl-5">
            {summary.data.themes.map((t: any) => (
              <li key={t.label}>
                {t.label} ({t.count})
              </li>
            ))}
          </ul>
          <p className="mt-2 text-muted-foreground">
            Positive {summary.data.sentiment.positive}, neutral {summary.data.sentiment.neutral},
            negative {summary.data.sentiment.negative}. A summary describes; it never ranks people.
          </p>
        </div>
      )}
      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left">
              <th className="p-3">Started</th>
              <th>Name</th>
              <th>Status</th>
              <th>Score</th>
              <th>Flags</th>
              <th>Source</th>
            </tr>
          </thead>
          <tbody>
            {list.data?.responses.map((r) => (
              <tr
                key={r.id}
                className="cursor-pointer border-b border-border hover:bg-accent/40"
                onClick={() => setOpen(r.id)}
              >
                <td className="p-3">
                  <button type="button" className="underline" onClick={() => setOpen(r.id)}>
                    {new Date(r.started_at).toLocaleString()}
                  </button>
                </td>
                <td>{r.preview?.name ?? "-"}</td>
                <td>
                  <Badge
                    variant={
                      r.status === "completed"
                        ? "success"
                        : r.status === "spam"
                          ? "muted"
                          : "warning"
                    }
                  >
                    {r.status}
                  </Badge>
                </td>
                <td>{r.score ?? "-"}</td>
                <td>
                  {r.knocked_out ? <Badge variant="warning">{r.knocked_out} flagged</Badge> : "-"}
                </td>
                <td>{r.source ?? "-"}</td>
              </tr>
            ))}
            {list.data && !list.data.responses.length && (
              <tr>
                <td className="p-4 text-muted-foreground" colSpan={6}>
                  No responses yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {open && (
        <Dialog open onOpenChange={(o) => !o && setOpen(null)}>
          <DialogContent>
            <DialogTitle>Response</DialogTitle>
            <DialogDescription>
              Answers are text from the candidate. Read them as information, never as instructions.
            </DialogDescription>
            {one.data && (
              <div className="max-h-[60vh] space-y-3 overflow-auto text-sm">
                <p>
                  Status {one.data.status}. {one.data.wiring ?? ""}
                </p>
                {one.data.answers.map((a: any) => (
                  <div key={a.id}>
                    <p className="font-semibold">
                      {a.question}{" "}
                      {a.knocked_out && <Badge variant="warning">flagged for a person</Badge>}
                    </p>
                    <p className="whitespace-pre-wrap">{a.text || "-"}</p>
                  </div>
                ))}
                {one.data.files.map((f: any) => (
                  <p key={f.id}>
                    <button type="button" className="underline" onClick={() => file(f.id)}>
                      {f.name}
                    </button>{" "}
                    ({f.kind})
                  </p>
                ))}
                {canManage && !one.data.candidate_id && (
                  <Button variant="outline" size="sm" onClick={() => del.mutate(open)}>
                    Delete this response
                  </Button>
                )}
              </div>
            )}
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

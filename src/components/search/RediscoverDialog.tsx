import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { History, UserPlus } from "lucide-react";
import { useEffect, useState } from "react";
import { toast, toastError } from "@/components/ats/toast";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { app, qs } from "@/lib/app-api";
import type { AddResult, RediscoverResponse } from "@/lib/search-types";
import { ResultRow } from "./ResultRow";

/** "Find past candidates for this job": people who agreed to be considered for future jobs, ranked by how well they fit, each with the reason. */
export function RediscoverDialog({
  jobId,
  jobTitle,
  open,
  onOpenChange,
  canAdd,
}: {
  jobId: string;
  jobTitle: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  canAdd: boolean;
}) {
  const qc = useQueryClient();
  const [city, setCity] = useState("");
  const [notice, setNotice] = useState("");
  const [expMin, setExpMin] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<AddResult | null>(null);
  const res = useQuery({
    queryKey: ["rediscover", jobId, city, notice, expMin],
    enabled: open,
    queryFn: () =>
      app<RediscoverResponse>(
        `/jobs/${jobId}/rediscover${qs({
          limit: 30,
          city,
          notice_max_days: notice,
          exp_min_months: expMin ? Number(expMin) * 12 : "",
        })}`,
      ),
  });
  useEffect(() => {
    if (!open) {
      setPicked(new Set());
      setPreview(null);
    }
  }, [open]);
  const hits = res.data?.data ?? [];
  const check = useMutation({
    mutationFn: () =>
      app<AddResult>(`/jobs/${jobId}/rediscover/add`, {
        method: "POST",
        body: { candidate_ids: [...picked], dry_run: true },
      }),
    onSuccess: setPreview,
    onError: toastError,
  });
  const add = useMutation({
    mutationFn: () =>
      app<AddResult>(`/jobs/${jobId}/rediscover/add`, {
        method: "POST",
        body: { candidate_ids: [...picked] },
      }),
    onSuccess: (r) => {
      toast(`${r.added} added to ${jobTitle}${r.skipped ? `, ${r.skipped} skipped` : ""}`);
      setPicked(new Set());
      setPreview(null);
      qc.invalidateQueries({ queryKey: ["rediscover", jobId] });
      qc.invalidateQueries({ queryKey: ["pipeline"] });
      qc.invalidateQueries({ queryKey: ["job", jobId] });
    },
    onError: toastError,
  });
  const toggle = (id: string) => {
    setPreview(null);
    setPicked((s) => {
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="top-[4vh] flex max-h-[92vh] w-[calc(100vw-1rem)] max-w-3xl flex-col sm:top-[6vh]">
        <DialogTitle className="flex items-center gap-2 text-lg font-bold">
          <History className="size-5" aria-hidden="true" /> Past candidates for {jobTitle}
        </DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground">
          People who agreed to be considered for future jobs, ranked by fit with this job. You
          decide who to add.
        </DialogDescription>
        <div className="mt-3 flex flex-wrap gap-2">
          <Input
            value={city}
            onChange={(e) => setCity(e.target.value)}
            placeholder="City"
            className="w-32"
            aria-label="City"
          />
          <Input
            value={notice}
            onChange={(e) => setNotice(e.target.value.replace(/\D/g, ""))}
            placeholder="Notice up to (days)"
            className="w-44"
            aria-label="Notice period up to, in days"
          />
          <Input
            value={expMin}
            onChange={(e) => setExpMin(e.target.value.replace(/\D/g, ""))}
            placeholder="Years from"
            className="w-32"
            aria-label="Experience from, in years"
          />
        </div>
        <div className="mt-3 min-h-0 flex-1 overflow-y-auto pr-1">
          {res.isPending ? (
            <div className="space-y-3">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-24 w-full" />
              ))}
            </div>
          ) : res.isError ? (
            <p className="text-sm" role="alert">
              We could not search: {(res.error as Error).message}
            </p>
          ) : hits.length === 0 ? (
            <p className="rounded-xl bg-muted px-4 py-6 text-center text-sm">
              Nobody fits yet. Only people who ticked "keep me in mind for future jobs", who are not
              already in this job, appear here.
            </p>
          ) : (
            <ul className="space-y-3">
              {hits.map((h) => (
                <ResultRow
                  key={h.id}
                  hit={h}
                  left={
                    canAdd ? (
                      <input
                        type="checkbox"
                        checked={picked.has(h.id)}
                        onChange={() => toggle(h.id)}
                        className="mt-2 size-4 shrink-0 accent-[var(--primary)]"
                        aria-label={`Select ${h.full_name}`}
                      />
                    ) : undefined
                  }
                />
              ))}
            </ul>
          )}
        </div>
        {canAdd && (
          <div className="mt-4 flex flex-wrap items-center gap-3 border-t pt-4">
            <span className="text-sm text-muted-foreground" aria-live="polite">
              {picked.size ? `${picked.size} selected` : "Tick the people you want to add"}
            </span>
            {preview && (
              <span className="text-sm">
                {preview.added} will be added with source "Rediscovery"
                {preview.skipped
                  ? `, ${preview.skipped} skipped (${preview.results.find((r) => !r.ok)?.reason ?? ""})`
                  : ""}
                .
              </span>
            )}
            <div className="ml-auto flex gap-2">
              {!preview ? (
                <Button disabled={!picked.size || check.isPending} onClick={() => check.mutate()}>
                  <UserPlus /> Review {picked.size || ""} to add
                </Button>
              ) : (
                <>
                  <Button variant="outline" onClick={() => setPreview(null)}>
                    Back
                  </Button>
                  <Button disabled={!preview.added || add.isPending} onClick={() => add.mutate()}>
                    <UserPlus /> Add {preview.added} to this job
                  </Button>
                </>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

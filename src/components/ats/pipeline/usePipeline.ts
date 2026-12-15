import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { app, qs } from "@/lib/app-api";
import type { Pipeline, Reason } from "@/lib/ats-types";
import { toast, toastError } from "../toast";

export const pipelineKey = (jobId: string, status: string) => ["pipeline", jobId, status] as const;

export function usePipeline(jobId: string, status = "active") {
  return useQuery({
    queryKey: pipelineKey(jobId, status),
    queryFn: () => app<Pipeline>(`/jobs/${jobId}/pipeline${qs({ status })}`),
    staleTime: 10_000,
  });
}
export function useReasons(kind: "reject" | "withdraw" = "reject") {
  return useQuery({
    queryKey: ["reasons", kind],
    queryFn: () => app<Reason[]>(`/rejection-reasons${qs({ kind })}`),
    staleTime: 600_000,
  });
}

/** Move one or many cards. The board updates at once and rolls back with a plain message if a stage rule says no. */
export function useMoveCards(jobId: string, status: string) {
  const qc = useQueryClient();
  const key = pipelineKey(jobId, status);
  return useMutation({
    mutationFn: async (v: { ids: string[]; stageId: string }) => {
      const r = await app<{
        results: { id: string; ok: boolean; error?: string }[];
        moved: number;
        failed: number;
      }>("/applications/bulk-move", { method: "POST", body: { ids: v.ids, stage_id: v.stageId } });
      return r;
    },
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<Pipeline>(key);
      if (prev) {
        const ids = new Set(v.ids);
        const now = new Date().toISOString();
        qc.setQueryData<Pipeline>(key, {
          ...prev,
          cards: prev.cards.map((c) =>
            ids.has(c.id)
              ? { ...c, stage_id: v.stageId, stage_entered_at: now, sla_state: "ok" }
              : c,
          ),
        });
      }
      return { prev };
    },
    onSuccess: (r) => {
      const bad = r.results.filter((x) => !x.ok);
      if (bad.length) toast(bad[0].error ?? "Some cards could not be moved", "error");
      else toast(r.moved === 1 ? "Moved" : `Moved ${r.moved} candidates`);
    },
    onError: (e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(key, ctx.prev);
      toastError(e);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["pipeline", jobId] }),
  });
}

export function useRejectCards(jobId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { ids: string[]; reasonId: string; note?: string; template?: string }) =>
      app<{ rejected: number; failed: number }>("/applications/bulk-reject", {
        method: "POST",
        body: {
          ids: v.ids,
          reason_id: v.reasonId,
          note: v.note || undefined,
          template: v.template,
        },
      }),
    onSuccess: (r) => {
      toast(
        r.failed
          ? `Rejected ${r.rejected}, ${r.failed} could not be rejected`
          : `Rejected ${r.rejected}`,
        r.failed ? "error" : "ok",
      );
      qc.invalidateQueries({ queryKey: ["pipeline", jobId] });
      qc.invalidateQueries({ queryKey: ["jobs"] });
    },
    onError: toastError,
  });
}

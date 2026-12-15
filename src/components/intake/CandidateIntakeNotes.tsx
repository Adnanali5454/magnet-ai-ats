import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Undo2 } from "lucide-react";
import { toast, toastError } from "@/components/ats/toast";
import { when } from "@/components/ats/ui";
import { Button } from "@/components/ui/button";
import { app } from "@/lib/app-api";
import type { Flag, MergeRow } from "@/lib/intake-types";
import { FlagList } from "./FlagList";

/** Candidate 360: the visible Manipulation attempt flag(s) and the merge history with Undo. Renders nothing when there is nothing to say. */
export function CandidateIntakeNotes({
  candidateId,
  canDecide,
}: {
  candidateId: string;
  canDecide: boolean;
}) {
  const qc = useQueryClient();
  const flags = useQuery({
    queryKey: ["candidate", candidateId, "flags"],
    queryFn: () => app<{ flags: Flag[] }>(`/candidates/${candidateId}/flags`),
    retry: false,
  });
  const merges = useQuery({
    queryKey: ["candidate", candidateId, "merges"],
    queryFn: () => app<{ merges: MergeRow[] }>(`/candidates/${candidateId}/merges`),
    retry: false,
  });
  const undo = useMutation({
    mutationFn: (id: string) => app(`/merges/${id}/undo`, { method: "POST", body: {} }),
    onSuccess: () => {
      toast("Merge undone");
      qc.invalidateQueries({ queryKey: ["candidate", candidateId] });
      qc.invalidateQueries({ queryKey: ["intake"] });
    },
    onError: toastError,
  });
  const f = flags.data?.flags ?? [];
  const m = (merges.data?.merges ?? []).filter((x) => !x.undone_at);
  if (!f.length && !m.length) return null;
  return (
    <div className="mb-5 space-y-3">
      {f.length > 0 && (
        <FlagList
          flags={f}
          canDecide={canDecide}
          onChanged={() => qc.invalidateQueries({ queryKey: ["candidate", candidateId, "flags"] })}
        />
      )}
      {m.length > 0 && (
        <section className="surface-card p-4 text-sm" aria-label="Merge history">
          <p className="font-semibold">Merged records</p>
          <ul className="mt-1 divide-y divide-border">
            {m.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                <span>Another record was merged into this person on {when(x.merged_at)}.</span>
                {x.can_undo && canDecide ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => undo.mutate(x.id)}
                    disabled={undo.isPending}
                  >
                    <Undo2 /> Undo (until{" "}
                    {new Date(x.undo_until).toLocaleDateString("en-IN", {
                      day: "numeric",
                      month: "short",
                    })}
                    )
                  </Button>
                ) : (
                  <span className="text-xs text-muted-foreground">Undo window over</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

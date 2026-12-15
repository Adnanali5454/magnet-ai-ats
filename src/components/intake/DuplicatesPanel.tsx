import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { GitMerge, Undo2 } from "lucide-react";
import { toast, toastError } from "@/components/ats/toast";
import { dateOnly, months } from "@/components/ats/ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { app } from "@/lib/app-api";
import type { DupSide, Duplicate } from "@/lib/intake-types";
import { SoftEmpty } from "./status";

const ON: Record<string, string> = {
  email: "same email",
  phone: "same phone",
  link: "same LinkedIn",
  name_company: "same name and company",
};

function Side({ s, label }: { s: DupSide; label: string }) {
  return (
    <div className="rounded-xl border border-border p-3 text-sm">
      <p className="text-xs font-semibold uppercase text-muted-foreground">{label}</p>
      <p className="mt-0.5 font-semibold">
        <Link
          to="/candidates/$candidateId"
          params={{ candidateId: s.id }}
          className="hover:underline"
        >
          {s.full_name}
        </Link>
      </p>
      <p className="text-muted-foreground">
        {[s.current_title ?? s.headline, s.current_company, s.city].filter(Boolean).join(" · ") ||
          "No details"}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        {s.total_experience_months != null
          ? `${months(s.total_experience_months)} experience · `
          : ""}
        {s.applications} applications · {s.files} files · added {dateOnly(s.created_at)}
        {s.source ? ` via ${s.source}` : ""}
      </p>
      {s.skills.length > 0 && <p className="mt-1 text-xs">{s.skills.join(", ")}</p>}
    </div>
  );
}

export function DuplicatesPanel() {
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ["intake", "duplicates"],
    queryFn: () => app<{ duplicates: Duplicate[] }>("/intake/duplicates?status=open"),
  });
  const merged = useQuery({
    queryKey: ["intake", "recent-merges"],
    queryFn: () => app<{ duplicates: Duplicate[] }>("/intake/duplicates?status=merged&limit=10"),
  });
  const decide = useMutation({
    mutationFn: (v: { id: string; action: "merge" | "keep_separate"; survivor?: string }) =>
      app(`/intake/duplicates/${v.id}/decide`, {
        method: "POST",
        body: { action: v.action, survivor_id: v.survivor, dry_run: false },
      }),
    onSuccess: (_r, v) => {
      toast(v.action === "merge" ? "Merged. You can undo this for 7 days." : "Kept separate");
      qc.invalidateQueries({ queryKey: ["intake"] });
    },
    onError: toastError,
  });
  const undo = useMutation({
    mutationFn: (id: string) => app(`/merges/${id}/undo`, { method: "POST", body: {} }),
    onSuccess: () => {
      toast("Merge undone");
      qc.invalidateQueries({ queryKey: ["intake"] });
    },
    onError: toastError,
  });
  const rows = list.data?.duplicates ?? [];
  return (
    <div className="space-y-5">
      <section className="space-y-4" aria-label="Probable duplicates">
        {list.isLoading ? (
          <p className="text-sm text-muted-foreground">Loading...</p>
        ) : rows.length === 0 ? (
          <SoftEmpty
            title="No duplicates waiting"
            text="When two records look like the same person, they show up here side by side. The same email is joined automatically."
          />
        ) : (
          rows.map((d) => (
            <article key={d.id} className="surface-card space-y-3 p-5">
              <div className="flex flex-wrap items-center gap-2">
                <GitMerge className="size-4 text-primary-text" aria-hidden />
                <h3 className="font-display text-base font-bold">Probably the same person</h3>
                {d.matched_on.map((m) => (
                  <Badge key={m} variant="warning">
                    {ON[m] ?? m}
                  </Badge>
                ))}
                <span className="text-xs text-muted-foreground">
                  {Math.round(d.confidence * 100)}% sure
                </span>
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                <Side s={d.existing} label="Already in Magnet" />
                <Side s={d.newer} label="Newer record" />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  onClick={() =>
                    decide.mutate({ id: d.id, action: "merge", survivor: d.existing.id })
                  }
                  disabled={decide.isPending}
                >
                  Merge into {d.existing.full_name}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => decide.mutate({ id: d.id, action: "merge", survivor: d.newer.id })}
                  disabled={decide.isPending}
                >
                  Merge into {d.newer.full_name}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => decide.mutate({ id: d.id, action: "keep_separate" })}
                  disabled={decide.isPending}
                >
                  Keep separate
                </Button>
              </div>
            </article>
          ))
        )}
      </section>
      {(merged.data?.duplicates.length ?? 0) > 0 && (
        <section className="surface-card p-5" aria-label="Recent merges">
          <h2 className="mb-2 font-display text-base font-bold">Recent merges</h2>
          <ul className="divide-y divide-border text-sm">
            {merged.data!.duplicates.map((d) => (
              <MergeRow key={d.id} d={d} onUndo={(id) => undo.mutate(id)} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function MergeRow({ d, onUndo }: { d: Duplicate; onUndo: (mergeId: string) => void }) {
  const merges = useQuery({
    queryKey: ["intake", "merges", d.existing.id],
    queryFn: () =>
      app<{
        merges: { id: string; merged_id: string; can_undo: boolean; undone_at: string | null }[];
      }>(`/candidates/${d.existing.id}/merges`),
  });
  const m = merges.data?.merges.find(
    (x) => [d.existing.id, d.newer.id].includes(x.merged_id) && x.can_undo,
  );
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2">
      <span>
        {d.existing.full_name} and {d.newer.full_name}
      </span>
      {m ? (
        <Button size="sm" variant="outline" onClick={() => onUndo(m.id)}>
          <Undo2 /> Undo
        </Button>
      ) : (
        <span className="text-xs text-muted-foreground">Undo window over</span>
      )}
    </li>
  );
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Job page tab: does verification gate the final offer, which checklist and letter template this job uses. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Field, Select } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { app } from "@/lib/app-api";

export function JobHiringTab({ jobId, canEdit }: { jobId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const s = useQuery({
    queryKey: ["hiring-settings", jobId],
    queryFn: () => app<any>(`/jobs/${jobId}/hiring-settings`),
  });
  const lists = useQuery({
    queryKey: ["checklists"],
    queryFn: () => app<{ checklists: any[] }>("/checklists"),
  });
  const tpl = useQuery({
    queryKey: ["offer-templates"],
    queryFn: () => app<{ templates: any[] }>("/offers/templates"),
  });
  const save = useMutation({
    mutationFn: (body: any) => app<any>(`/jobs/${jobId}/hiring-settings`, { method: "PUT", body }),
    onSuccess: () => {
      toast("Saved");
      void qc.invalidateQueries({ queryKey: ["hiring-settings", jobId] });
    },
    onError: toastError,
  });
  const v = s.data;
  if (!v) return null;
  return (
    <section
      className="surface-card max-w-2xl space-y-4 p-5"
      aria-label="Offer and verification settings"
    >
      <h2 className="text-base">Offer and verification</h2>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-1"
          disabled={!canEdit}
          checked={v.verification_required}
          onChange={(e) => save.mutate({ verification_required: e.target.checked })}
        />
        <span>
          <b>Verify before the final offer.</b> The offer cannot be sent until the required
          documents are accepted and employer answers are in.
        </span>
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-1"
          disabled={!canEdit || !v.verification_required}
          checked={v.require_background_check}
          onChange={(e) => save.mutate({ require_background_check: e.target.checked })}
        />
        <span>
          <b>Also require a background check.</b> A person must read the result.
        </span>
      </label>
      <Field label="Document checklist">
        <Select
          disabled={!canEdit}
          value={v.checklist_template_id ?? ""}
          onChange={(e) => save.mutate({ checklist_template_id: e.target.value || null })}
        >
          <option value="">Automatic (job type, then the default)</option>
          {(lists.data?.checklists ?? []).map((c: any) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Offer letter template">
        <Select
          disabled={!canEdit}
          value={v.offer_template_id ?? ""}
          onChange={(e) => save.mutate({ offer_template_id: e.target.value || null })}
        >
          <option value="">Default</option>
          {(tpl.data?.templates ?? []).map((t: any) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </Select>
      </Field>
    </section>
  );
}

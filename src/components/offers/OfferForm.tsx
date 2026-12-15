/* eslint-disable @typescript-eslint/no-explicit-any */
/** Offer builder: role details, joining date, pay (CTC and components) and the letter template. Pay lines must add up to the CTC. */
import { useMutation, useQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Field, Select, fieldCls } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { app } from "@/lib/app-api";
import {
  COMPONENT_KINDS,
  compProblem,
  suggestedComponents,
  sumComponents,
  type CompComponent,
} from "@/lib/offers";

export function OfferForm({
  applicationId,
  offer,
  jobDefaults,
  onClose,
  onSaved,
}: {
  applicationId: string;
  /** an existing draft to edit (pay must be visible to you) */
  offer?: any;
  jobDefaults?: { designation?: string; department?: string | null; location?: string | null };
  onClose: () => void;
  onSaved: (o: any) => void;
}) {
  const tpl = useQuery({
    queryKey: ["offer-templates"],
    queryFn: () => app<{ templates: any[] }>("/offers/templates"),
  });
  const c = offer?.compensation;
  const [f, setF] = useState({
    designation: offer?.designation ?? jobDefaults?.designation ?? "",
    department: offer?.department ?? jobDefaults?.department ?? "",
    grade: offer?.grade ?? "",
    location: offer?.location ?? jobDefaults?.location ?? "",
    reports_to: offer?.reports_to ?? "",
    joining_date: offer?.joining_date ?? "",
    probation_months: offer?.probation_months ?? 3,
    notice_period_days: offer?.notice_period_days ?? "",
    valid_until: offer?.valid_until ? offer.valid_until.slice(0, 10) : "",
    template_id: offer?.template_id ?? "",
    currency: c?.currency ?? "INR",
    annual_ctc: c?.annual_ctc ?? "",
    joining_bonus: c?.joining_bonus ?? "",
  });
  const [lines, setLines] = useState<CompComponent[]>(c?.components ?? []);
  const set = (k: string, v: unknown) => setF((x) => ({ ...x, [k]: v as never }));
  const ctc = Number(f.annual_ctc) || 0;
  const comp = {
    currency: f.currency,
    annual_ctc: ctc,
    components: lines.map((l) => ({ ...l, annual: Number(l.annual) || 0 })),
    ...(Number(f.joining_bonus) > 0 ? { joining_bonus: Number(f.joining_bonus) } : {}),
  };
  const problem = lines.length ? compProblem(comp) : null;
  const split = () => {
    const t =
      tpl.data?.templates.find((x: any) => x.id === f.template_id) ??
      tpl.data?.templates.find((x: any) => x.is_default);
    setLines(suggestedComponents(ctc, t?.component_defaults));
  };
  const save = useMutation({
    mutationFn: () => {
      const body: any = {
        designation: f.designation || undefined,
        department: f.department || null,
        grade: f.grade || null,
        location: f.location || null,
        reports_to: f.reports_to || null,
        joining_date: f.joining_date || null,
        probation_months: Number(f.probation_months),
        notice_period_days: f.notice_period_days === "" ? null : Number(f.notice_period_days),
        valid_until: f.valid_until
          ? new Date(`${f.valid_until}T23:59:59+05:30`).toISOString()
          : null,
        template_id: f.template_id || null,
        compensation: comp,
      };
      return offer
        ? app<any>(`/offers/${offer.id}`, { method: "PATCH", body })
        : app<any>("/offers", { method: "POST", body: { application_id: applicationId, ...body } });
    },
    onSuccess: (o) => {
      toast(offer ? "Offer saved" : "Draft offer created");
      onSaved(o);
    },
    onError: toastError,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
        <DialogTitle>{offer ? `Edit offer ${offer.code}` : "Make an offer"}</DialogTitle>
        <DialogDescription>
          Fill in the role and the pay. HR approves before anything is sent.
        </DialogDescription>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field label="Role (designation)">
            <input
              className={fieldCls}
              value={f.designation}
              onChange={(e) => set("designation", e.target.value)}
            />
          </Field>
          <Field label="Department">
            <input
              className={fieldCls}
              value={f.department ?? ""}
              onChange={(e) => set("department", e.target.value)}
            />
          </Field>
          <Field label="Grade">
            <input
              className={fieldCls}
              value={f.grade ?? ""}
              onChange={(e) => set("grade", e.target.value)}
            />
          </Field>
          <Field label="Location">
            <input
              className={fieldCls}
              value={f.location ?? ""}
              onChange={(e) => set("location", e.target.value)}
            />
          </Field>
          <Field label="Reports to">
            <input
              className={fieldCls}
              value={f.reports_to ?? ""}
              onChange={(e) => set("reports_to", e.target.value)}
            />
          </Field>
          <Field label="Joining date">
            <input
              type="date"
              className={fieldCls}
              value={f.joining_date ?? ""}
              onChange={(e) => set("joining_date", e.target.value)}
            />
          </Field>
          <Field label="Probation (months)">
            <input
              type="number"
              min={0}
              max={12}
              className={fieldCls}
              value={f.probation_months}
              onChange={(e) => set("probation_months", e.target.value)}
            />
          </Field>
          <Field label="Notice period (days)">
            <input
              type="number"
              min={0}
              max={180}
              className={fieldCls}
              value={f.notice_period_days}
              onChange={(e) => set("notice_period_days", e.target.value)}
            />
          </Field>
          <Field label="Offer valid until" hint="Empty means 7 days after it is sent.">
            <input
              type="date"
              className={fieldCls}
              value={f.valid_until}
              onChange={(e) => set("valid_until", e.target.value)}
            />
          </Field>
          <Field label="Letter template">
            <Select value={f.template_id} onChange={(e) => set("template_id", e.target.value)}>
              <option value="">Default</option>
              {(tpl.data?.templates ?? [])
                .filter((t: any) => t.active)
                .map((t: any) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
            </Select>
          </Field>
        </div>
        <fieldset className="mt-5 space-y-3 rounded-xl border border-border p-4">
          <legend className="px-1 text-sm font-semibold">Pay (per year)</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Currency">
              <input
                className={fieldCls}
                maxLength={3}
                value={f.currency}
                onChange={(e) => set("currency", e.target.value.toUpperCase())}
              />
            </Field>
            <Field label="Annual CTC">
              <input
                type="number"
                min={0}
                className={fieldCls}
                value={f.annual_ctc}
                onChange={(e) => set("annual_ctc", e.target.value)}
              />
            </Field>
            <Field label="Joining bonus (one time)">
              <input
                type="number"
                min={0}
                className={fieldCls}
                value={f.joining_bonus}
                onChange={(e) => set("joining_bonus", e.target.value)}
              />
            </Field>
          </div>
          <div className="space-y-2">
            {lines.map((l, i) => (
              <div key={i} className="grid grid-cols-[1fr_7rem_8rem_2.5rem] items-center gap-2">
                <input
                  aria-label="Component name"
                  className={fieldCls}
                  value={l.name}
                  onChange={(e) =>
                    setLines(lines.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))
                  }
                />
                <Select
                  aria-label="Kind"
                  value={l.kind}
                  onChange={(e) =>
                    setLines(
                      lines.map((x, j) => (j === i ? { ...x, kind: e.target.value as never } : x)),
                    )
                  }
                >
                  {COMPONENT_KINDS.map((k) => (
                    <option key={k}>{k}</option>
                  ))}
                </Select>
                <input
                  aria-label="Amount per year"
                  type="number"
                  min={0}
                  className={fieldCls}
                  value={l.annual}
                  onChange={(e) =>
                    setLines(
                      lines.map((x, j) =>
                        j === i ? { ...x, annual: e.target.value as never } : x,
                      ),
                    )
                  }
                />
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Remove line"
                  onClick={() => setLines(lines.filter((_, j) => j !== i))}
                >
                  <Trash2 />
                </Button>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setLines([...lines, { name: "", kind: "earning", annual: 0 }])}
            >
              <Plus /> Add a line
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={!ctc} onClick={split}>
              Suggest a split
            </Button>
            <span className="text-xs text-muted-foreground">
              Lines add up to {sumComponents(comp.components)} of {ctc}
            </span>
          </div>
          {problem && (
            <p role="alert" className="text-sm text-pole-text">
              {problem}
            </p>
          )}
        </fieldset>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={save.isPending || !f.designation || !!problem || !lines.length}
            onClick={() => save.mutate()}
          >
            {offer ? "Save offer" : "Create draft"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

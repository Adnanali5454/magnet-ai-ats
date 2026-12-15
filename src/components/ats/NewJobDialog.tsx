import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { app, appPage, qs } from "@/lib/app-api";
import {
  PIPELINE_TEMPLATES,
  PIPELINE_TEMPLATE_KEYS,
  EMPLOYMENT_TYPES,
  LOCATION_TYPES,
  labelOf,
} from "@/lib/ats";
import type { JobDetail, JobRow, Requisition } from "@/lib/ats-types";
import { Field, Select } from "./ui";
import { toastError } from "./toast";

export function NewJobDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [title, setTitle] = useState("");
  const [team, setTeam] = useState("");
  const [template, setTemplate] = useState("tech");
  const [employmentType, setEmployment] = useState("full_time");
  const [locationType, setLocationType] = useState("onsite");
  const [locations, setLocations] = useState("");
  const [fromTemplate, setFromTemplate] = useState("");
  const [fromReq, setFromReq] = useState("");
  const orgs = useQuery({
    queryKey: ["org-options"],
    queryFn: () => app<{ departments: string[] }>("/org-options"),
    enabled: open,
  });
  const templates = useQuery({
    queryKey: ["jobs", "templates"],
    queryFn: () => appPage<JobRow>(`/jobs${qs({ templates: true })}`),
    enabled: open,
  });
  const reqs = useQuery({
    queryKey: ["requisitions", "approved"],
    queryFn: () => appPage<Requisition>(`/requisitions${qs({ status: "approved" })}`),
    enabled: open,
  });

  const create = useMutation({
    mutationFn: async () => {
      if (fromTemplate)
        return app<JobDetail>(`/jobs/${fromTemplate}/clone`, {
          method: "POST",
          body: { title: title || undefined },
        });
      const r = reqs.data?.data.find((x) => x.id === fromReq);
      return app<JobDetail>("/jobs", {
        method: "POST",
        body: {
          title: title.trim(),
          team: team || r?.department || undefined,
          pipelineTemplate: template,
          employmentType,
          locationType,
          locations: locations
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          headcount: r?.headcount ?? 1,
          requisitionId: r?.id,
        },
      });
    },
    onSuccess: (j) => {
      qc.invalidateQueries({ queryKey: ["jobs"] });
      onOpenChange(false);
      navigate({ to: "/jobs/$jobId", params: { jobId: j.id } });
    },
    onError: toastError,
  });
  const ready = fromTemplate ? true : title.trim().length >= 2;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogTitle className="text-lg">New job</DialogTitle>
        <DialogDescription className="mt-1 text-sm text-muted-foreground">
          Start with the basics. You can write the description, set stages and add the team on the
          next page.
        </DialogDescription>
        <form
          className="mt-4 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) create.mutate();
          }}
        >
          {(reqs.data?.data.length ?? 0) > 0 && (
            <Field
              label="From an approved requisition"
              hint="Fills the team and headcount for you."
            >
              <Select
                value={fromReq}
                onChange={(e) => {
                  setFromReq(e.target.value);
                  const r = reqs.data?.data.find((x) => x.id === e.target.value);
                  if (r && !title) setTitle(r.title);
                }}
              >
                <option value="">Not from a requisition</option>
                {reqs.data!.data.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.code}: {r.title}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {(templates.data?.data.length ?? 0) > 0 && (
            <Field label="Start from a job template">
              <Select value={fromTemplate} onChange={(e) => setFromTemplate(e.target.value)}>
                <option value="">Blank job</option>
                {templates.data!.data.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.template_name ?? t.title}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label="Job title">
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Senior Event Producer"
              autoFocus
            />
          </Field>
          {!fromTemplate && (
            <>
              <Field label="Team">
                <Input
                  list="org-departments"
                  value={team}
                  onChange={(e) => setTeam(e.target.value)}
                  placeholder="Operations"
                />
                <datalist id="org-departments">
                  {orgs.data?.departments.map((d) => (
                    <option key={d} value={d} />
                  ))}
                </datalist>
              </Field>
              <Field
                label="Hiring steps"
                hint={PIPELINE_TEMPLATES[template as keyof typeof PIPELINE_TEMPLATES].stages
                  .map((s) => s.name)
                  .join(" > ")}
              >
                <Select value={template} onChange={(e) => setTemplate(e.target.value)}>
                  {PIPELINE_TEMPLATE_KEYS.map((k) => (
                    <option key={k} value={k}>
                      {PIPELINE_TEMPLATES[k].label}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Type">
                  <Select value={employmentType} onChange={(e) => setEmployment(e.target.value)}>
                    {EMPLOYMENT_TYPES.map((k) => (
                      <option key={k} value={k}>
                        {labelOf(k)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Where">
                  <Select value={locationType} onChange={(e) => setLocationType(e.target.value)}>
                    {LOCATION_TYPES.map((k) => (
                      <option key={k} value={k}>
                        {labelOf(k)}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <Field label="Cities" hint="Separate with commas.">
                <Input
                  value={locations}
                  onChange={(e) => setLocations(e.target.value)}
                  placeholder="Mumbai, Pune"
                />
              </Field>
            </>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!ready || create.isPending}>
              {create.isPending ? "Creating..." : "Create job"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

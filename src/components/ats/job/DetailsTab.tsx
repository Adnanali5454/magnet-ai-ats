import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Sparkles, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { app } from "@/lib/app-api";
import { EMPLOYMENT_TYPES, LOCATION_TYPES, labelOf } from "@/lib/ats";
import type { JobDetail } from "@/lib/ats-types";
import { Field, Select, fieldCls, when } from "../ui";
import { toast, toastError } from "../toast";

interface Draft {
  description: string;
  seo_title: string;
  social: Record<string, string>;
  inclusive_flags: { phrase: string; suggestion: string }[];
  screening_criteria: { criterion: string; must: boolean; weight: number }[];
  model: string;
  mock: boolean;
  generated_at: string;
}

const list = (s: string) =>
  s
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

function init(job: JobDetail) {
  return {
    title: job.title,
    team: job.team ?? "",
    employmentType: job.employment_type,
    locationType: job.location_type,
    locations: job.locations.join(", "),
    headcount: String(job.headcount),
    expMin: job.exp_min_years == null ? "" : String(job.exp_min_years),
    expMax: job.exp_max_years == null ? "" : String(job.exp_max_years),
    salMin: job.salary_min == null ? "" : String(job.salary_min),
    salMax: job.salary_max == null ? "" : String(job.salary_max),
    salVisible: job.salary_visible,
    target: job.target_date ?? "",
    must: job.skills_must.join(", "),
    nice: job.skills_nice.join(", "),
    description: job.description,
  };
}

export function DetailsTab({
  job,
  canEdit,
  canAi,
}: {
  job: JobDetail;
  canEdit: boolean;
  canAi: boolean;
}) {
  const qc = useQueryClient();
  const [f, setF] = useState(() => init(job));
  const [notes, setNotes] = useState("");
  const draft = (job.jd_meta as { draft?: Draft }).draft;
  useEffect(() => setF(init(job)), [job.id, job.description, job.title, job.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["job", job.id] });
    qc.invalidateQueries({ queryKey: ["jobs"] });
  };
  const save = useMutation({
    mutationFn: () =>
      app("/jobs/" + job.id, {
        method: "PATCH",
        body: {
          title: f.title,
          team: f.team || undefined,
          employmentType: f.employmentType,
          locationType: f.locationType,
          locations: list(f.locations),
          expMinYears: f.expMin === "" ? undefined : Number(f.expMin),
          expMaxYears: f.expMax === "" ? undefined : Number(f.expMax),
          salaryMin: f.salMin === "" ? undefined : Number(f.salMin),
          salaryMax: f.salMax === "" ? undefined : Number(f.salMax),
          salaryVisible: f.salVisible,
          skillsMust: list(f.must),
          skillsNice: list(f.nice),
          headcount: Number(f.headcount) || 1,
          targetDate: f.target || null,
          description: f.description,
        },
      }),
    onSuccess: () => {
      toast("Saved");
      refresh();
    },
    onError: toastError,
  });
  const ai = useMutation({
    mutationFn: () =>
      app("/jobs/" + job.id + "/description-draft", { method: "POST", body: { notes } }),
    onSuccess: () => {
      toast("Draft ready. Read it, edit it, then approve.");
      refresh();
    },
    onError: toastError,
  });
  const approve = useMutation({
    mutationFn: () => app("/jobs/" + job.id + "/approve-description", { method: "POST", body: {} }),
    onSuccess: () => {
      toast("Description approved");
      refresh();
    },
    onError: toastError,
  });
  const set =
    (k: keyof ReturnType<typeof init>) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
      setF((s) => ({
        ...s,
        [k]: e.target.type === "checkbox" ? (e.target as HTMLInputElement).checked : e.target.value,
      }));
  const dirty = JSON.stringify(f) !== JSON.stringify(init(job));
  const ro = !canEdit;

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
      <div className="space-y-6">
        <section className="surface-card space-y-4 p-5">
          <h2 className="text-lg">About the role</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Title">
              <Input value={f.title} onChange={set("title")} disabled={ro} />
            </Field>
            <Field label="Team">
              <Input value={f.team} onChange={set("team")} disabled={ro} />
            </Field>
            <Field label="Type">
              <Select value={f.employmentType} onChange={set("employmentType")} disabled={ro}>
                {EMPLOYMENT_TYPES.map((k) => (
                  <option key={k} value={k}>
                    {labelOf(k)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Where">
              <Select value={f.locationType} onChange={set("locationType")} disabled={ro}>
                {LOCATION_TYPES.map((k) => (
                  <option key={k} value={k}>
                    {labelOf(k)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Cities" hint="Separate with commas.">
              <Input value={f.locations} onChange={set("locations")} disabled={ro} />
            </Field>
            <Field label="People to hire">
              <Input
                type="number"
                min={1}
                value={f.headcount}
                onChange={set("headcount")}
                disabled={ro}
              />
            </Field>
            <Field label="Experience from (years)">
              <Input
                type="number"
                min={0}
                value={f.expMin}
                onChange={set("expMin")}
                disabled={ro}
              />
            </Field>
            <Field label="Experience to (years)">
              <Input
                type="number"
                min={0}
                value={f.expMax}
                onChange={set("expMax")}
                disabled={ro}
              />
            </Field>
            {job.salary_min !== null || canEdit ? (
              <>
                <Field label="Pay from (per year)">
                  <Input
                    type="number"
                    min={0}
                    value={f.salMin}
                    onChange={set("salMin")}
                    disabled={ro}
                  />
                </Field>
                <Field label="Pay to (per year)">
                  <Input
                    type="number"
                    min={0}
                    value={f.salMax}
                    onChange={set("salMax")}
                    disabled={ro}
                  />
                </Field>
              </>
            ) : null}
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <input
                type="checkbox"
                checked={f.salVisible}
                onChange={set("salVisible")}
                disabled={ro}
                className="size-4 accent-[var(--primary)]"
              />{" "}
              Show the pay range on the job post
            </label>
            <Field label="Target date to fill">
              <Input type="date" value={f.target} onChange={set("target")} disabled={ro} />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Must have skills" hint="Separate with commas.">
              <Input value={f.must} onChange={set("must")} disabled={ro} />
            </Field>
            <Field label="Nice to have skills">
              <Input value={f.nice} onChange={set("nice")} disabled={ro} />
            </Field>
          </div>
        </section>

        <section className="surface-card space-y-3 p-5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg">Job description</h2>
            {job.description_status === "approved" ? (
              <Badge variant="success">
                <CheckCircle2 className="mr-1 size-3" /> Approved
              </Badge>
            ) : (
              <Badge variant="warning">Needs approval</Badge>
            )}
          </div>
          <textarea
            value={f.description}
            onChange={set("description")}
            disabled={ro}
            rows={12}
            aria-label="Job description"
            className={fieldCls + " h-auto py-2 font-sans leading-relaxed"}
            placeholder="Write the job post here, or let the AI helper draft it from a few notes."
          />
          {canEdit && (
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={() => save.mutate()} disabled={!dirty || save.isPending}>
                {save.isPending ? "Saving..." : "Save changes"}
              </Button>
              <Button
                variant="outline"
                onClick={() => approve.mutate()}
                disabled={
                  dirty ||
                  !job.description.trim() ||
                  job.description_status === "approved" ||
                  approve.isPending
                }
              >
                Approve description
              </Button>
              {dirty && (
                <span className="text-xs text-muted-foreground">Save first, then approve.</span>
              )}
            </div>
          )}
        </section>
      </div>

      <aside className="space-y-6">
        {canAi && canEdit && (
          <section className="surface-card space-y-3 p-5" aria-label="AI helper">
            <h2 className="flex items-center gap-2 text-lg">
              <Sparkles className="size-4 text-primary-text" /> AI helper
            </h2>
            <p className="text-sm text-muted-foreground">
              Add a few notes. The helper drafts the post in the the company voice. You read it,
              edit it and approve it.
            </p>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={4}
              className={fieldCls + " h-auto py-2"}
              placeholder="Runs events end to end, 3+ years, Mumbai, fast paced"
              aria-label="Notes for the AI helper"
            />
            <Button onClick={() => ai.mutate()} disabled={notes.trim().length < 2 || ai.isPending}>
              {ai.isPending ? "Drafting..." : "Draft with AI"}
            </Button>
            {draft && (
              <div className="space-y-3 border-t border-border pt-3 text-sm">
                <p className="text-xs text-muted-foreground">
                  Draft by {draft.mock ? "Mock AI (no key set)" : draft.model} on{" "}
                  {when(draft.generated_at)}. Not saved to the job until you use it.
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setF((s) => ({ ...s, description: draft.description }))}
                >
                  Use this description
                </Button>
                {draft.inclusive_flags.length > 0 ? (
                  <div className="rounded-lg bg-warning/15 p-3" role="note">
                    <p className="flex items-center gap-1 font-semibold">
                      <TriangleAlert className="size-4" /> Inclusive language check
                    </p>
                    <ul className="mt-1 list-disc pl-5">
                      {draft.inclusive_flags.map((x) => (
                        <li key={x.phrase}>
                          {x.phrase}: try {x.suggestion}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <p className="text-success-text">Inclusive language check: nothing to fix.</p>
                )}
                <div>
                  <p className="font-semibold">Search title</p>
                  <p>{draft.seo_title}</p>
                </div>
                <div>
                  <p className="font-semibold">Short posts</p>
                  <dl className="mt-1 space-y-1">
                    {Object.entries(draft.social).map(([k, v]) => (
                      <div key={k}>
                        <dt className="inline font-medium capitalize">{k}: </dt>
                        <dd className="inline text-muted-foreground">{v}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
                <div>
                  <p className="font-semibold">Screening criteria draft</p>
                  <ul className="mt-1 list-disc pl-5">
                    {draft.screening_criteria.map((c) => (
                      <li key={c.criterion}>
                        {c.criterion} {c.must ? "(must have)" : ""}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
          </section>
        )}
        <section className="surface-card p-5 text-sm">
          <h2 className="text-lg">Screening questions</h2>
          {(job.screening_questions as { question: string; required: boolean }[]).length === 0 ? (
            <p className="mt-2 text-muted-foreground">No screening questions yet.</p>
          ) : (
            <ol className="mt-2 list-decimal space-y-1 pl-5">
              {(job.screening_questions as { question: string; required: boolean }[]).map((q) => (
                <li key={q.question}>
                  {q.question}
                  {q.required ? " (required)" : ""}
                </li>
              ))}
            </ol>
          )}
        </section>
      </aside>
    </div>
  );
}

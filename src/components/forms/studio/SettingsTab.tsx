/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Field, Select } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { app } from "@/lib/app-api";

export function SettingsTab({ form, canManage }: { form: any; canManage: boolean }) {
  const qc = useQueryClient();
  const s = form.settings;
  const jobs = useQuery({
    queryKey: ["forms", "jobs"],
    queryFn: () => app<{ id: string; title: string }[]>("/jobs?status=open"),
  });
  const pools = useQuery({
    queryKey: ["forms", "pools"],
    queryFn: () => app<{ id: string; name: string }[]>("/pools"),
  });
  const [name, setName] = useState(form.name);
  const [slug, setSlug] = useState(form.slug);
  const patch = useMutation({
    mutationFn: (b: any) => app(`/forms/${form.id}`, { method: "PATCH", body: b }),
    onSuccess: () => {
      toast("Saved");
      void qc.invalidateQueries({ queryKey: ["forms"] });
    },
    onError: toastError,
  });
  const st = (settings: any) => patch.mutate({ settings });
  const ab = useMutation({
    mutationFn: (b: any) => app(`/forms/${form.id}/ab`, { method: "PUT", body: b }),
    onSuccess: () => {
      toast("A/B test updated");
      void qc.invalidateQueries({ queryKey: ["forms"] });
    },
    onError: toastError,
  });
  const [rec, setRec] = useState({
    after_hours: s.recovery.afterHours,
    subject: s.recovery.subject,
    body: s.recovery.body,
  });
  const recSave = useMutation({
    mutationFn: (b: any) => app(`/forms/${form.id}/recovery`, { method: "PUT", body: b }),
    onSuccess: () => {
      toast("Recovery updated");
      void qc.invalidateQueries({ queryKey: ["forms"] });
    },
    onError: toastError,
  });
  const dt = (iso: string | null) => (iso ? iso.slice(0, 16) : "");
  const local = (v: string) => (v ? new Date(v).toISOString() : null);
  const dis = !canManage;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <section className="space-y-4 rounded-xl border border-border bg-card p-4">
        <h2 className="text-lg font-semibold">Form</h2>
        <Field label="Name">
          <Input disabled={dis} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Address (/f/...)">
          <Input
            disabled={dis || form.status === "published"}
            value={slug}
            onChange={(e) => setSlug(e.target.value.toLowerCase())}
          />
        </Field>
        <Button
          disabled={dis || patch.isPending}
          onClick={() => patch.mutate({ name, slug: slug !== form.slug ? slug : undefined })}
        >
          Save name and address
        </Button>
        <h2 className="pt-2 text-lg font-semibold">What happens with answers</h2>
        <Field label="Create">
          <Select disabled={dis} value={s.wiring} onChange={(e) => st({ wiring: e.target.value })}>
            <option value="none">Nothing: keep answers on the form</option>
            <option value="candidate">A candidate</option>
            <option value="application">A candidate and an application for the job</option>
          </Select>
        </Field>
        <Field label="Job">
          <Select
            disabled={dis}
            value={s.jobId ?? ""}
            onChange={(e) => st({ job_id: e.target.value || null })}
          >
            <option value="">None (a job can come from the job URL value)</option>
            {jobs.data?.map((j) => (
              <option key={j.id} value={j.id}>
                {j.title}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Talent pool">
          <Select
            disabled={dis}
            value={s.poolId ?? ""}
            onChange={(e) => st({ pool_id: e.target.value || null })}
          >
            <option value="">None</option>
            {pools.data?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Campaign name">
          <Input
            disabled={dis}
            defaultValue={s.campaign ?? ""}
            onBlur={(e) =>
              e.target.value !== (s.campaign ?? "") && st({ campaign: e.target.value || null })
            }
          />
        </Field>
        <Field label="Drive or event id (campus drive, walk-in)">
          <Input
            disabled={dis}
            defaultValue={s.driveId ?? ""}
            onBlur={(e) =>
              e.target.value !== (s.driveId ?? "") && st({ drive_id: e.target.value || null })
            }
          />
        </Field>
      </section>
      <section className="space-y-4 rounded-xl border border-border bg-card p-4">
        <h2 className="text-lg font-semibold">Limits and protection</h2>
        <Field label="One response per">
          <Select disabled={dis} value={s.dedupe} onChange={(e) => st({ dedupe: e.target.value })}>
            <option value="email">email address</option>
            <option value="none">anyone (no limit)</option>
          </Select>
        </Field>
        <Field label="Stop after this many responses">
          <Input
            disabled={dis}
            type="number"
            defaultValue={s.responseLimit ?? ""}
            onBlur={(e) => st({ response_limit: e.target.value ? Number(e.target.value) : null })}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Opens at">
            <Input
              disabled={dis}
              type="datetime-local"
              defaultValue={dt(s.opensAt)}
              onBlur={(e) => st({ opens_at: local(e.target.value) })}
            />
          </Field>
          <Field label="Closes at">
            <Input
              disabled={dis}
              type="datetime-local"
              defaultValue={dt(s.closeAt)}
              onBlur={(e) => st({ close_at: local(e.target.value) })}
            />
          </Field>
        </div>
        <Field label="Message when closed">
          <Input
            disabled={dis}
            defaultValue={s.closedMessage}
            onBlur={(e) => st({ closed_message: e.target.value })}
          />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            disabled={dis}
            checked={s.captcha}
            onChange={(e) => st({ captcha: e.target.checked })}
          />{" "}
          Ask for a captcha check (needs a verifier set up on the server)
        </label>
        <p className="text-sm text-muted-foreground">
          Always on: a hidden trap field, rate limits per connection and email, a speed check, and
          virus scanning of uploads.
        </p>
        <h2 className="pt-2 text-lg font-semibold">A/B test</h2>
        <p className="text-sm text-muted-foreground">
          Visitors are split between version A and B (edit B in the Build tab's variant switch).
          Publish to start. The Insights tab compares completion.
        </p>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              disabled={dis}
              checked={s.ab.enabled}
              onChange={(e) => ab.mutate({ enabled: e.target.checked })}
            />{" "}
            Run an A/B test
          </label>
          <Input
            aria-label="Percent who see B"
            className="w-24"
            type="number"
            min={0}
            max={100}
            defaultValue={s.ab.weightB}
            disabled={dis}
            onBlur={(e) => ab.mutate({ enabled: s.ab.enabled, weight_b: Number(e.target.value) })}
          />{" "}
          <span className="text-sm">% see B</span>
        </div>
        <h2 className="pt-2 text-lg font-semibold">Finish-later reminder</h2>
        <p className="text-sm text-muted-foreground">
          One reminder with a link to carry on, sent to people who gave their email and stopped.
          Nothing is sent until a person approves the exact words below.
        </p>
        <Field label="Send after (hours)">
          <Input
            disabled={dis}
            type="number"
            value={rec.after_hours}
            onChange={(e) => setRec({ ...rec, after_hours: Number(e.target.value) })}
          />
        </Field>
        <Field label="Subject">
          <Input
            disabled={dis}
            value={rec.subject}
            onChange={(e) => setRec({ ...rec, subject: e.target.value })}
          />
        </Field>
        <Field label="Message ({{name}}, {{link}}, {{form}} are filled in)">
          <textarea
            disabled={dis}
            className="min-h-24 w-full rounded-lg border border-border bg-card p-2 text-sm"
            value={rec.body}
            onChange={(e) => setRec({ ...rec, body: e.target.value })}
          />
        </Field>
        <p className="text-sm">
          {s.recovery.approvedAt
            ? `Approved ${new Date(s.recovery.approvedAt).toLocaleString()}.`
            : "Not approved yet."}{" "}
          {s.recovery.enabled ? "Reminders are on." : "Reminders are off."}
        </p>
        <div className="flex gap-2">
          <Button
            disabled={dis || recSave.isPending}
            onClick={() => recSave.mutate({ enabled: false, ...rec, approve: true })}
          >
            I approve these words
          </Button>
          <Button
            variant="outline"
            disabled={dis || recSave.isPending || !s.recovery.approvedAt}
            onClick={() => recSave.mutate({ enabled: !s.recovery.enabled })}
          >
            {s.recovery.enabled ? "Turn off" : "Turn on"}
          </Button>
        </div>
      </section>
    </div>
  );
}

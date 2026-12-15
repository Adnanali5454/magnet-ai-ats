import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Field, Select, fieldCls } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { Button } from "@/components/ui/button";
import { app, appPage } from "@/lib/app-api";
import type { Any } from "./shared";

export default function Paste() {
  const [text, setText] = useState("");
  const [source, setSource] = useState<"paste" | "linkedin_comment">("paste");
  const [jobId, setJobId] = useState("");
  const [consent, setConsent] = useState(false);
  const jobs = useQuery({
    queryKey: ["capture", "jobs"],
    queryFn: () => appPage<Any>("/jobs?status=open"),
  });
  const body = { text, source, job_id: jobId || null };
  const preview = useMutation({
    mutationFn: () => app<Any>("/capture/paste/preview", { method: "POST", body }),
    onError: toastError,
  });
  const save = useMutation({
    mutationFn: () =>
      app<Any>("/capture/paste", { method: "POST", body: { ...body, consent_confirmed: consent } }),
    onSuccess: (r) => {
      toast(
        `Saved ${r.saved ?? 0}. Check the intake Review screen for anything Magnet was unsure about.`,
      );
      preview.reset();
    },
    onError: toastError,
  });
  const p = preview.data;
  const jobList: Any[] = jobs.data?.data ?? [];
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="space-y-3">
        <Field
          label="Paste a profile, a resume, or many lines"
          hint="Several people: separate them with a line of ---, or one line each like: Asha Rao, asha@example.com, +91 98765 43210"
        >
          <textarea
            className={`${fieldCls} h-64 py-2 font-mono`}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="What is it?">
            <Select value={source} onChange={(e) => setSource(e.target.value as never)}>
              <option value="paste">Profiles or resumes</option>
              <option value="linkedin_comment">LinkedIn comments (name and email)</option>
            </Select>
          </Field>
          <Field label="Job (optional)">
            <Select value={jobId} onChange={(e) => setJobId(e.target.value)}>
              <option value="">Talent pool only</option>
              {jobList.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.title}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Button
          disabled={text.trim().length < 3 || preview.isPending}
          onClick={() => preview.mutate()}
        >
          Preview what Magnet reads
        </Button>
      </div>
      <div>
        {p && (
          <div className="surface-card p-4 text-sm">
            <div className="mb-2 font-semibold">
              {p.count} {p.count === 1 ? "entry" : "entries"} found
              {p.truncated ? " (the text was cut at 500,000 characters)" : ""}
            </div>
            <ul className="mb-3 max-h-80 space-y-2 overflow-y-auto">
              {p.entries.map((e: Any) => (
                <li key={e.index} className="rounded-lg bg-muted p-2">
                  <div className="font-semibold">{e.full_name ?? "Name from the text"}</div>
                  <div className="text-xs text-muted-foreground">
                    {[e.email, e.phone, e.linkedin].filter(Boolean).join("  ") ||
                      "No contact found"}
                  </div>
                  {e.problems.map((m: string) => (
                    <div key={m} className="text-xs text-warning-text">
                      {m}
                    </div>
                  ))}
                </li>
              ))}
            </ul>
            <label className="mb-3 flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-1"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
              />
              <span>
                These people agreed to be contacted, or I may keep their details for hiring.
              </span>
            </label>
            <Button
              disabled={!consent || p.count === 0 || save.isPending}
              onClick={() => save.mutate()}
            >
              Save {p.count} through intake
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

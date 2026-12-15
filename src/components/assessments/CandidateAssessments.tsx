/* eslint-disable @typescript-eslint/no-explicit-any */
/** Candidate 360 panel: test results for the current application, and a way to send a test. Aliased and scoped on the server. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ClipboardCheck } from "lucide-react";
import { useState } from "react";
import { Select } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { app, qs } from "@/lib/app-api";

export function CandidateAssessments({
  applicationId,
  jobId,
  canInvite,
}: {
  applicationId: string;
  jobId: string;
  canInvite: boolean;
}) {
  const qc = useQueryClient();
  const res = useQuery({
    queryKey: ["assessments", "application", applicationId],
    queryFn: () => app<{ assessments: any[] }>(`/applications/${applicationId}/assessments`),
  });
  const tests = useQuery({
    queryKey: ["assessments", "job", jobId],
    enabled: canInvite,
    queryFn: () =>
      app<{ assessments: any[] }>(`/assessments${qs({ job_id: jobId, status: "published" })}`),
  });
  const [pick, setPick] = useState("");
  const send = useMutation({
    mutationFn: () =>
      app<any>(`/assessments/${pick}/invites`, {
        method: "POST",
        body: { application_ids: [applicationId], channel: "email" },
      }),
    onSuccess: (r) => {
      toast(r.invited ? "Test sent" : `Not sent: ${r.skipped?.[0]?.reason ?? "already invited"}`);
      void qc.invalidateQueries({ queryKey: ["assessments"] });
    },
    onError: toastError,
  });
  const rows = res.data?.assessments ?? [];
  const open = (tests.data?.assessments ?? []).filter(
    (t) => !rows.some((r) => r.assessment_id === t.id && r.status !== "expired"),
  );
  if (res.isError) return null;
  return (
    <section className="surface-card space-y-3 p-5" aria-label="Tests">
      <h2 className="flex items-center gap-2 text-base">
        <ClipboardCheck className="size-4 text-primary-text" aria-hidden="true" /> Tests
      </h2>
      {rows.length === 0 && (
        <p className="text-sm text-muted-foreground">No tests sent for this job yet.</p>
      )}
      <ul className="space-y-2">
        {rows.map((r) => (
          <li
            key={`${r.assessment_id}-${r.attempt_id ?? r.status}`}
            className="flex flex-wrap items-center gap-2 text-sm"
          >
            <span className="min-w-32 flex-1 font-semibold">{r.name}</span>
            {r.percent != null ? (
              <Badge variant={r.needs_review ? "warning" : r.passed ? "success" : "muted"}>
                {Math.round(r.percent)}%{r.needs_review ? " (to grade)" : ""}
              </Badge>
            ) : (
              <Badge variant="muted">{r.status.replace("_", " ")}</Badge>
            )}
            {r.flag_severity === "warn" && <Badge variant="warning">signals</Badge>}
            {r.attempt_id && (
              <Link
                to="/assessments/attempt/$attemptId"
                params={{ attemptId: r.attempt_id }}
                className="text-xs underline"
              >
                Open
              </Link>
            )}
          </li>
        ))}
      </ul>
      {canInvite && open.length > 0 && (
        <div className="flex gap-2">
          <Select aria-label="Test to send" value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">Send a test...</option>
            {open.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
          <Button size="sm" disabled={!pick || send.isPending} onClick={() => send.mutate()}>
            Send
          </Button>
        </div>
      )}
    </section>
  );
}

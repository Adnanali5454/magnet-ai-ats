/* eslint-disable @typescript-eslint/no-explicit-any */
/** Candidate 360: documents, employer checks and background checks of the current application, and the verification gate. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Field, Select, fieldCls, when } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { app } from "@/lib/app-api";
import { BG_STATUS_LABELS, DOC_STATUS_LABELS } from "@/lib/offers";

const DOC_VARIANT: Record<string, "default" | "muted" | "pole" | "success" | "warning"> = {
  requested: "muted",
  uploaded: "warning",
  accepted: "success",
  rejected: "pole",
};

export function VerificationPanel({
  applicationId,
  canManage,
  isSession,
}: {
  applicationId: string;
  canManage: boolean;
  isSession: boolean;
}) {
  const qc = useQueryClient();
  const key = ["verification", applicationId];
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const gate = useQuery({
    queryKey: [...key, "gate"],
    queryFn: () => app<any>(`/applications/${applicationId}/verification-gate`),
  });
  const docs = useQuery({
    queryKey: [...key, "docs"],
    queryFn: () => app<{ documents: any[] }>(`/applications/${applicationId}/documents`),
  });
  const emp = useQuery({
    queryKey: [...key, "emp"],
    queryFn: () =>
      app<{ verifications: any[] }>(`/applications/${applicationId}/employer-verifications`),
  });
  const bg = useQuery({
    queryKey: [...key, "bg"],
    queryFn: () => app<any>(`/applications/${applicationId}/background-checks`),
  });
  const post = useMutation({
    mutationFn: (v: { path: string; body?: any; ok: string }) =>
      app<any>(v.path, { method: "POST", body: v.body ?? {} }).then(() => v.ok),
    onSuccess: (ok) => {
      toast(ok);
      void refresh();
    },
    onError: toastError,
  });
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({
    employer_name: "",
    contact_name: "",
    contact_email: "",
    title: "",
    from: "",
    to: "",
  });
  const [pkg, setPkg] = useState("standard");
  const [consentNote, setConsentNote] = useState("");
  if (gate.isError) return null;
  const g = gate.data;
  return (
    <section className="surface-card space-y-4 p-5" aria-label="Verification">
      <h2 className="flex items-center gap-2 text-base">
        <ShieldCheck className="size-4 text-primary-text" aria-hidden="true" /> Verification
      </h2>
      {g && (
        <p className="text-sm">
          {g.required ? (
            g.ready ? (
              <Badge variant="success">Ready for the final offer</Badge>
            ) : (
              <Badge variant="warning">Not ready for the final offer</Badge>
            )
          ) : (
            <span className="text-muted-foreground">
              This job does not ask for verification before the offer.
            </span>
          )}
        </p>
      )}
      {g?.required && !g.ready && (
        <ul className="list-disc pl-5 text-sm text-muted-foreground">
          {g.blockers.map((b: string) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
      )}

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">Documents</h3>
          {canManage && (
            <Button
              size="sm"
              variant="outline"
              disabled={post.isPending}
              onClick={() =>
                post.mutate({
                  path: `/applications/${applicationId}/documents/request`,
                  body: { stage: "all" },
                  ok: "Documents requested",
                })
              }
            >
              Ask for documents
            </Button>
          )}
        </div>
        {(docs.data?.documents ?? []).length === 0 && (
          <p className="text-sm text-muted-foreground">Nothing requested yet.</p>
        )}
        <ul className="space-y-2 text-sm">
          {(docs.data?.documents ?? []).map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-2">
              <span className="min-w-40 flex-1">
                {d.label}
                {d.required ? "" : " (optional)"}
              </span>
              <Badge variant={DOC_VARIANT[d.status] ?? "muted"}>
                {DOC_STATUS_LABELS[d.status] ?? d.status}
              </Badge>
              {d.scan === "skipped" && (
                <span className="text-xs text-muted-foreground">not virus scanned</span>
              )}
              {d.file_name && (
                <button
                  className="text-xs underline"
                  onClick={() =>
                    app<any>(`/documents/${d.id}/link`)
                      .then((r) => window.open(r.url, "_blank", "noopener"))
                      .catch(toastError)
                  }
                >
                  Open
                </button>
              )}
              {canManage && d.status === "uploaded" && (
                <>
                  <Button
                    size="sm"
                    onClick={() =>
                      post.mutate({
                        path: `/documents/${d.id}/review`,
                        body: { decision: "accept" },
                        ok: "Accepted",
                      })
                    }
                  >
                    Accept
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const note = window.prompt("What is wrong with the file?");
                      if (note)
                        post.mutate({
                          path: `/documents/${d.id}/review`,
                          body: { decision: "reject", note },
                          ok: "Sent back",
                        });
                    }}
                  >
                    Send back
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">Past employers</h3>
          {canManage && (
            <Button size="sm" variant="outline" onClick={() => setAdding(!adding)}>
              Check an employer
            </Button>
          )}
        </div>
        {adding && (
          <form
            className="grid gap-2 rounded-lg bg-muted/40 p-3 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              post.mutate({
                path: `/applications/${applicationId}/employer-verifications`,
                body: {
                  employer_name: form.employer_name,
                  contact_name: form.contact_name || undefined,
                  contact_email: form.contact_email,
                  claim: {
                    title: form.title || undefined,
                    from: form.from || undefined,
                    to: form.to || undefined,
                  },
                },
                ok: "Email sent to the employer",
              });
              setAdding(false);
            }}
          >
            <Field label="Employer">
              <input
                required
                className={fieldCls}
                value={form.employer_name}
                onChange={(e) => setForm({ ...form, employer_name: e.target.value })}
              />
            </Field>
            <Field label="HR contact name">
              <input
                className={fieldCls}
                value={form.contact_name}
                onChange={(e) => setForm({ ...form, contact_name: e.target.value })}
              />
            </Field>
            <Field label="HR contact email">
              <input
                required
                type="email"
                className={fieldCls}
                value={form.contact_email}
                onChange={(e) => setForm({ ...form, contact_email: e.target.value })}
              />
            </Field>
            <Field label="Role the candidate claims">
              <input
                className={fieldCls}
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
              />
            </Field>
            <Field label="From (yyyy-mm)">
              <input
                className={fieldCls}
                placeholder="2021-04"
                value={form.from}
                onChange={(e) => setForm({ ...form, from: e.target.value })}
              />
            </Field>
            <Field label="To (yyyy-mm)">
              <input
                className={fieldCls}
                placeholder="2024-06"
                value={form.to}
                onChange={(e) => setForm({ ...form, to: e.target.value })}
              />
            </Field>
            <div className="sm:col-span-2">
              <Button type="submit" size="sm">
                Send the email
              </Button>
            </div>
          </form>
        )}
        <ul className="space-y-3 text-sm">
          {(emp.data?.verifications ?? []).map((v) => (
            <li key={v.id} className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{v.employer_name}</span>
                <Badge
                  variant={
                    v.status === "replied" ? "success" : v.status === "sent" ? "warning" : "muted"
                  }
                >
                  {v.status}
                </Badge>
                {v.status === "sent" && (
                  <span className="text-xs text-muted-foreground">
                    sent {when(v.sent_at)}, {v.reminders} reminders
                  </span>
                )}
                {canManage && v.status === "sent" && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      post.mutate({
                        path: `/employer-verifications/${v.id}/remind`,
                        ok: "Reminder sent",
                      })
                    }
                  >
                    Remind
                  </Button>
                )}
                {canManage && ["draft", "sent"].includes(v.status) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      post.mutate({
                        path: `/employer-verifications/${v.id}/cancel`,
                        ok: "Cancelled",
                      })
                    }
                  >
                    Cancel
                  </Button>
                )}
                {canManage && ["sent", "expired"].includes(v.status) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      const note = window.prompt("What did they tell you (by email or phone)?");
                      if (note)
                        post.mutate({
                          path: `/employer-verifications/${v.id}/reply`,
                          body: { via: "email", confirms: "yes", note },
                          ok: "Answer recorded",
                        });
                    }}
                  >
                    Record an answer
                  </Button>
                )}
              </div>
              {v.reply && (
                <p className="rounded-lg bg-muted/40 p-2 text-xs">
                  Employer says: {v.reply.confirms}
                  {v.reply.title ? `, ${v.reply.title}` : ""}
                  {v.reply.from ? `, ${v.reply.from} to ${v.reply.to ?? "now"}` : ""}.{" "}
                  {v.reply.note}
                </p>
              )}
              {v.to_verify?.length > 0 && (
                <ul className="list-disc pl-5 text-xs text-warning-text">
                  {v.to_verify.map((x: string) => (
                    <li key={x}>To verify: {x}</li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold">Background check</h3>
        {bg.data && !bg.data.vendor && (
          <p className="text-sm text-muted-foreground">
            No vendor is switched on. A Magnet Admin can do it under Integrations.
          </p>
        )}
        {bg.data?.vendor?.sandbox && (
          <p className="text-xs text-warning-text">
            Practice vendor: results are invented and not a real check.
          </p>
        )}
        <ul className="space-y-2 text-sm">
          {(bg.data?.background_checks ?? []).map((b: any) => (
            <li key={b.id} className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span>{b.package}</span>
                <Badge
                  variant={
                    b.status === "complete" ? "success" : b.status === "failed" ? "pole" : "warning"
                  }
                >
                  {BG_STATUS_LABELS[b.status] ?? b.status}
                </Badge>
                {b.result && (
                  <Badge variant={b.result === "clear" ? "success" : "warning"}>{b.result}</Badge>
                )}
                {b.reviewed && (
                  <span className="text-xs text-muted-foreground">read by a person</span>
                )}
                {canManage && ["requested", "in_progress"].includes(b.status) && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      post.mutate({
                        path: `/background-checks/${b.id}/refresh`,
                        ok: "Checked with the vendor",
                      })
                    }
                  >
                    Check now
                  </Button>
                )}
                {canManage &&
                  b.status === "complete" &&
                  !b.reviewed &&
                  b.result !== "clear" &&
                  isSession && (
                    <Button
                      size="sm"
                      onClick={() => {
                        const note = window.prompt("Your decision note");
                        if (note)
                          post.mutate({
                            path: `/background-checks/${b.id}/review`,
                            body: { decision: "cleared", note },
                            ok: "Recorded",
                          });
                      }}
                    >
                      I have read it: cleared
                    </Button>
                  )}
              </div>
              {b.lines?.length > 0 && (
                <ul className="list-disc pl-5 text-xs text-muted-foreground">
                  {b.lines.map((l: any) => (
                    <li key={l.check}>
                      {l.check}: {l.status}. {l.note}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
        {canManage && bg.data?.vendor && (
          <div className="flex flex-wrap items-end gap-2">
            <Select
              aria-label="Package"
              value={pkg}
              onChange={(e) => setPkg(e.target.value)}
              className="max-w-56"
            >
              {bg.data.vendor.packages.map((p: any) => (
                <option key={p.key} value={p.key}>
                  {p.label}
                </option>
              ))}
            </Select>
            <input
              aria-label="How the candidate agreed"
              className={`${fieldCls} max-w-64`}
              placeholder="Or: how they agreed (email)"
              value={consentNote}
              onChange={(e) => setConsentNote(e.target.value)}
            />
            <Button
              size="sm"
              disabled={post.isPending}
              onClick={() =>
                post.mutate({
                  path: `/applications/${applicationId}/background-checks`,
                  body: { package: pkg, consent_recorded_by_staff: !!consentNote.trim() },
                  ok: "Background check ordered",
                })
              }
            >
              Order
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

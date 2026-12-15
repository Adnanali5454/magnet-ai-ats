/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { UserPlus } from "lucide-react";
import { useState } from "react";
import { Field, Select, fieldCls, dateOnly } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { EmptyState } from "@/components/shell/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { app } from "@/lib/app-api";
import { REFERRAL_CONSENT_TEXT } from "@/lib/offers";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";

export const Route = createFileRoute("/_app/referrals")({ component: ReferralsPage });

const V: Record<string, "default" | "muted" | "pole" | "success" | "warning"> = {
  received: "muted",
  in_review: "default",
  offer: "warning",
  hired: "success",
  closed: "pole",
  withdrawn: "pole",
  duplicate: "muted",
};

function ReferralsPage() {
  const { data: session } = useSession();
  const roles = session?.user.roles ?? [];
  const qc = useQueryClient();
  const mine = useQuery({
    queryKey: ["referrals", "mine"],
    queryFn: () => app<any>("/referrals/mine"),
    enabled: can(roles, "referrals.submit"),
  });
  const jobs = useQuery({
    queryKey: ["referrals", "jobs"],
    queryFn: () => app<{ jobs: any[] }>("/referrals/jobs"),
    enabled: can(roles, "referrals.submit"),
  });
  const all = useQuery({
    queryKey: ["referrals", "all"],
    queryFn: () => app<{ referrals: any[] }>("/referrals"),
    enabled: can(roles, "referrals.manage"),
  });
  const [f, setF] = useState({
    job_id: "",
    name: "",
    email: "",
    phone: "",
    relationship: "",
    note: "",
    consent: false,
  });
  const submit = useMutation({
    mutationFn: () =>
      app<any>("/referrals", {
        method: "POST",
        body: {
          ...f,
          phone: f.phone || undefined,
          relationship: f.relationship || undefined,
          note: f.note || undefined,
        },
      }),
    onSuccess: (r) => {
      toast(r.message);
      setF({
        job_id: "",
        name: "",
        email: "",
        phone: "",
        relationship: "",
        note: "",
        consent: false,
      });
      void qc.invalidateQueries({ queryKey: ["referrals"] });
    },
    onError: toastError,
  });
  const bonus = useMutation({
    mutationFn: (v: { id: string; bonus_status: string }) =>
      app<any>(`/referrals/${v.id}/bonus`, {
        method: "POST",
        body: { bonus_status: v.bonus_status },
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["referrals"] }),
    onError: toastError,
  });
  if (session && !can(roles, "referrals.submit"))
    return (
      <EmptyState
        icon={UserPlus}
        title="Referrals are for employees"
        description="Sign in with your company account to refer someone."
      />
    );
  const rules = mine.data?.rules;
  return (
    <div>
      <PageHeader
        title="Referrals"
        description={rules?.intro ?? "Refer someone you know and follow how it is going."}
      />
      <div className="grid gap-5 lg:grid-cols-2">
        <section className="surface-card space-y-3 p-5" aria-label="Refer someone">
          <h2 className="text-base">Refer someone</h2>
          <Field label="Job">
            <Select value={f.job_id} onChange={(e) => setF({ ...f, job_id: e.target.value })}>
              <option value="">Choose a job</option>
              {(jobs.data?.jobs ?? []).map((j: any) => (
                <option key={j.id} value={j.id}>
                  {j.title}
                  {j.team ? ` (${j.team})` : ""}
                </option>
              ))}
            </Select>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Their name">
              <input
                className={fieldCls}
                value={f.name}
                onChange={(e) => setF({ ...f, name: e.target.value })}
              />
            </Field>
            <Field label="Their email">
              <input
                type="email"
                className={fieldCls}
                value={f.email}
                onChange={(e) => setF({ ...f, email: e.target.value })}
              />
            </Field>
            <Field label="Phone (optional)">
              <input
                className={fieldCls}
                value={f.phone}
                onChange={(e) => setF({ ...f, phone: e.target.value })}
              />
            </Field>
            <Field label="How you know them">
              <input
                className={fieldCls}
                value={f.relationship}
                onChange={(e) => setF({ ...f, relationship: e.target.value })}
              />
            </Field>
          </div>
          <Field label="Why are they a good fit?">
            <textarea
              className={`${fieldCls} h-20 py-2`}
              value={f.note}
              onChange={(e) => setF({ ...f, note: e.target.value })}
            />
          </Field>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={f.consent}
              onChange={(e) => setF({ ...f, consent: e.target.checked })}
            />
            <span>{mine.data?.consent_text ?? REFERRAL_CONSENT_TEXT}</span>
          </label>
          <Button
            disabled={!f.job_id || !f.name || !f.email || !f.consent || submit.isPending}
            onClick={() => submit.mutate()}
          >
            Send referral
          </Button>
        </section>
        <section className="surface-card space-y-3 p-5" aria-label="Bonus rules">
          <h2 className="text-base">Referral bonus</h2>
          {(rules?.rules ?? []).length === 0 && (
            <p className="text-sm text-muted-foreground">HR has not published bonus rules yet.</p>
          )}
          <ul className="space-y-2 text-sm">
            {(rules?.rules ?? []).map((r: any) => (
              <li key={r.label} className="rounded-lg bg-muted/50 p-3">
                <b>{r.label}</b>
                {r.amount != null ? `: ${r.currency} ${r.amount}` : ""}
                <p className="text-muted-foreground">{r.condition}</p>
              </li>
            ))}
          </ul>
        </section>
      </div>
      <section className="surface-card mt-5 space-y-3 p-5" aria-label="My referrals">
        <h2 className="text-base">My referrals</h2>
        {(mine.data?.referrals ?? []).length === 0 && (
          <p className="text-sm text-muted-foreground">You have not referred anyone yet.</p>
        )}
        <ul className="space-y-2 text-sm">
          {(mine.data?.referrals ?? []).map((r: any) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2">
              <span className="min-w-40 flex-1 font-semibold">
                {r.name}{" "}
                <span className="font-normal text-muted-foreground">for {r.job_title}</span>
              </span>
              <Badge variant={V[r.status] ?? "muted"}>{r.status_label}</Badge>
              <span className="text-xs text-muted-foreground">
                Bonus: {r.bonus_status.replace("_", " ")}
              </span>
              <span className="text-xs text-muted-foreground">{dateOnly(r.created_at)}</span>
            </li>
          ))}
        </ul>
      </section>
      {can(roles, "referrals.manage") && (
        <section className="surface-card mt-5 space-y-3 p-5" aria-label="All referrals">
          <h2 className="text-base">All referrals (HR)</h2>
          <ul className="space-y-2 text-sm">
            {(all.data?.referrals ?? []).map((r: any) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2">
                <span className="min-w-40 flex-1">
                  <b>{r.name}</b> for {r.job_title}, referred by {r.referrer}
                </span>
                <Badge variant={V[r.status] ?? "muted"}>{r.status_label}</Badge>
                <Select
                  aria-label="Bonus state"
                  className="max-w-40"
                  value={r.bonus_status}
                  onChange={(e) => bonus.mutate({ id: r.id, bonus_status: e.target.value })}
                >
                  {["pending", "eligible", "paid", "not_eligible"].map((s) => (
                    <option key={s} value={s}>
                      {s.replace("_", " ")}
                    </option>
                  ))}
                </Select>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

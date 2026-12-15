/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { FileSignature } from "lucide-react";
import { useState } from "react";
import { Field, fieldCls, when, dateOnly } from "@/components/ats/ui";
import { toast, toastError } from "@/components/ats/toast";
import { OfferForm } from "@/components/offers/OfferForm";
import { EVENT_LABELS, OfferStatusBadge, inr } from "@/components/offers/shared";
import { EmptyState } from "@/components/shell/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { app } from "@/lib/app-api";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";

export const Route = createFileRoute("/_app/offers/$offerId")({ component: OfferPage });

function Ask({
  title,
  text,
  label,
  needText,
  danger,
  onClose,
  onGo,
  busy,
}: {
  title: string;
  text: string;
  label: string;
  needText?: string;
  danger?: boolean;
  onClose: () => void;
  onGo: (note: string) => void;
  busy: boolean;
}) {
  const [note, setNote] = useState("");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{text}</DialogDescription>
        {needText && (
          <Field label={needText} className="mt-3">
            <textarea
              className={`${fieldCls} h-24 py-2`}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={danger ? "pole" : "default"}
            disabled={busy || (!!needText && !note.trim())}
            onClick={() => onGo(note)}
          >
            {label}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function OfferPage() {
  const { offerId } = Route.useParams();
  const { data: session } = useSession();
  const roles = session?.user.roles ?? [];
  const qc = useQueryClient();
  const [edit, setEdit] = useState(false);
  const [ask, setAsk] = useState<null | "approve" | "reject" | "send" | "withdraw" | "handoff">(
    null,
  );
  const [hire, setHire] = useState(false);
  const [allowMissing, setAllowMissing] = useState(false);
  const q = useQuery({
    queryKey: ["offer", offerId],
    queryFn: () => app<any>(`/offers/${offerId}`),
    refetchInterval: 30_000,
  });
  const o = q.data;
  const gate = useQuery({
    queryKey: ["offer", offerId, "gate"],
    enabled:
      !!o &&
      ["approved", "pending_approval", "draft"].includes(o.status) &&
      can(roles, "verification.view"),
    queryFn: () => app<any>(`/applications/${o.application_id}/verification-gate`),
  });
  const done = (msg: string) => (r: any) => {
    toast(msg);
    setAsk(null);
    void qc.invalidateQueries({ queryKey: ["offer", offerId] });
    void qc.invalidateQueries({ queryKey: ["offers"] });
    return r;
  };
  const act = useMutation({
    mutationFn: (v: { path: string; body: any; ok: string }) =>
      app<any>(`/offers/${offerId}/${v.path}`, { method: "POST", body: v.body }).then(done(v.ok)),
    onError: toastError,
  });
  if (q.isLoading) return <Skeleton className="h-64 w-full" />;
  if (q.isError || !o)
    return (
      <EmptyState
        icon={FileSignature}
        title="We could not open this offer"
        description="It may not exist, or it belongs to a job you cannot see."
      />
    );
  const pending = o.approvals.find((a: any) => a.step === o.current_step && a.status === "pending");
  const mayApprove =
    o.status === "pending_approval" &&
    can(roles, "offers.approve") &&
    pending &&
    (roles.includes(pending.role) || roles.includes("magnet_admin"));
  const canManage = can(roles, "offers.manage");
  const canSend = can(roles, "offers.send");
  const comp = o.compensation;
  return (
    <div>
      <PageHeader
        title={`Offer ${o.code}`}
        description={`${o.designation} for ${o.candidate_name}`}
        crumbs={[{ label: "Home", to: "/" }, { label: "Offers", to: "/offers" }, { label: o.code }]}
        actions={<OfferStatusBadge status={o.status} />}
      />
      <div className="grid gap-5 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-5">
          <section className="surface-card space-y-3 p-5" aria-label="Details">
            <h2 className="text-base">Details</h2>
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              {[
                [
                  "Candidate",
                  <Link
                    key="c"
                    to="/candidates/$candidateId"
                    params={{ candidateId: o.candidate_id }}
                    className="underline"
                  >
                    {o.candidate_name}
                  </Link>,
                ],
                ["Job", o.job_title],
                ["Role", o.designation],
                ["Department", o.department],
                ["Grade", o.grade],
                ["Location", o.location],
                ["Reports to", o.reports_to],
                ["Joining date", dateOnly(o.joining_date)],
                ["Probation", `${o.probation_months} months`],
                ["Valid until", dateOnly(o.valid_until)],
              ].map(([k, v]) => (
                <div key={String(k)}>
                  <dt className="text-xs text-muted-foreground">{k}</dt>
                  <dd className="font-medium">{v || "Not set"}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section className="surface-card space-y-3 p-5" aria-label="Pay">
            <h2 className="text-base">Pay</h2>
            {o.pay_hidden || !comp ? (
              <p className="text-sm text-muted-foreground">
                Pay is hidden for your role. People with the compensation privilege can see it.
              </p>
            ) : (
              <>
                <p className="text-lg font-bold">{inr(comp.annual_ctc, comp.currency)} per year</p>
                <ul className="space-y-1 text-sm">
                  {comp.components.map((c: any) => (
                    <li key={c.name} className="flex justify-between gap-3">
                      <span>
                        {c.name} <span className="text-xs text-muted-foreground">({c.kind})</span>
                      </span>
                      <span>{inr(c.annual, comp.currency)}</span>
                    </li>
                  ))}
                  {comp.joining_bonus ? (
                    <li className="flex justify-between gap-3">
                      <span>Joining bonus</span>
                      <span>{inr(comp.joining_bonus, comp.currency)}</span>
                    </li>
                  ) : null}
                </ul>
              </>
            )}
          </section>

          {o.letter && (
            <section className="surface-card space-y-3 p-5" aria-label="Letter">
              <h2 className="text-base">Letter preview</h2>
              <p className="text-xs text-muted-foreground">
                This is Magnet's preview. The signed letter is made by the HRIS's Offer letter
                template.
              </p>
              <pre className="whitespace-pre-wrap rounded-lg bg-muted/50 p-4 font-sans text-sm">
                {o.letter}
              </pre>
            </section>
          )}

          {o.counters?.length > 0 && (
            <section className="surface-card space-y-2 p-5" aria-label="Candidate asks">
              <h2 className="text-base">The candidate asked for a change</h2>
              {o.counters.map((c: any) => (
                <p key={c.at} className="rounded-lg bg-muted/50 p-3 text-sm">
                  {c.note}
                  <span className="mt-1 block text-xs text-muted-foreground">{when(c.at)}</span>
                </p>
              ))}
            </section>
          )}

          <section className="surface-card space-y-2 p-5" aria-label="Timeline">
            <h2 className="text-base">Timeline</h2>
            <ul className="space-y-2 text-sm">
              {o.events.map((e: any) => (
                <li key={e.id} className="flex flex-wrap gap-x-3">
                  <span className="text-xs text-muted-foreground">{when(e.at)}</span>
                  <span>{EVENT_LABELS[e.type] ?? e.type}</span>
                  {e.data?.comment && (
                    <span className="text-muted-foreground">"{e.data.comment}"</span>
                  )}
                  <span className="text-xs text-muted-foreground">{e.actor}</span>
                </li>
              ))}
            </ul>
          </section>
        </div>

        <aside className="space-y-5">
          <section className="surface-card space-y-3 p-5" aria-label="What next">
            <h2 className="text-base">What next</h2>
            {(o.status === "draft" || o.status === "rejected") && canManage && (
              <div className="flex flex-wrap gap-2">
                {!o.pay_hidden && (
                  <Button variant="outline" size="sm" onClick={() => setEdit(true)}>
                    Edit
                  </Button>
                )}
                <Button
                  size="sm"
                  disabled={act.isPending}
                  onClick={() =>
                    act.mutate({ path: "submit", body: {}, ok: "Sent to HR for approval" })
                  }
                >
                  Ask HR to approve
                </Button>
              </div>
            )}
            {mayApprove && (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => setAsk("approve")}>
                  Approve
                </Button>
                <Button size="sm" variant="outline" onClick={() => setAsk("reject")}>
                  Send back
                </Button>
              </div>
            )}
            {o.status === "pending_approval" && !mayApprove && (
              <p className="text-sm text-muted-foreground">
                Waiting for {pending?.label ?? "an approver"}.
              </p>
            )}
            {o.status === "approved" && canSend && (
              <Button size="sm" onClick={() => setAsk("send")}>
                Send to the candidate
              </Button>
            )}
            {["sent", "viewed"].includes(o.status) && (
              <p className="text-sm text-muted-foreground">
                With the candidate. The page updates when they sign.
              </p>
            )}
            {o.status === "signed" &&
              can(roles, "offers.handoff") &&
              o.handoff.status === "none" && (
                <Button size="sm" onClick={() => setAsk("handoff")}>
                  Start onboarding in HRIS
                </Button>
              )}
            {o.status === "signed" && o.handoff.status !== "none" && (
              <p className="text-sm">
                HRIS:{" "}
                <Badge
                  variant={
                    o.handoff.status === "approved"
                      ? "success"
                      : o.handoff.status === "failed"
                        ? "pole"
                        : "warning"
                  }
                >
                  {o.handoff.status}
                </Badge>
              </p>
            )}
            {canManage && !["signed", "withdrawn", "declined", "expired"].includes(o.status) && (
              <Button size="sm" variant="ghost" onClick={() => setAsk("withdraw")}>
                Withdraw
              </Button>
            )}
            {o.hris.offer && canManage && (
              <Button
                size="sm"
                variant="ghost"
                disabled={act.isPending}
                onClick={() =>
                  act.mutate({ path: "refresh", body: {}, ok: "Checked with HRIS" })
                }
              >
                Check HRIS now
              </Button>
            )}
            {o.status === "rejected" && (
              <p className="text-sm text-pole-text">
                Sent back: {o.approvals.find((a: any) => a.status === "rejected")?.comment}
              </p>
            )}
            {gate.data?.required && !gate.data.ready && (
              <div className="rounded-lg bg-warning/15 p-3 text-sm">
                <p className="font-semibold">Verification is not finished</p>
                <ul className="list-disc pl-5">
                  {gate.data.blockers.slice(0, 5).map((b: string) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          <section className="surface-card space-y-2 p-5" aria-label="Approvals">
            <h2 className="text-base">Approvals</h2>
            {o.approvals.length === 0 && (
              <p className="text-sm text-muted-foreground">Not asked yet.</p>
            )}
            <ol className="space-y-2 text-sm">
              {o.approvals.map((a: any) => (
                <li key={a.id}>
                  <span className="font-semibold">{a.label}</span>{" "}
                  <Badge
                    variant={
                      a.status === "approved"
                        ? "success"
                        : a.status === "rejected"
                          ? "pole"
                          : "muted"
                    }
                  >
                    {a.status}
                  </Badge>
                  {a.decided_via === "decision_link" && (
                    <span className="ml-1 text-xs text-muted-foreground">from Teams link</span>
                  )}
                  {a.comment && <p className="text-xs text-muted-foreground">"{a.comment}"</p>}
                </li>
              ))}
            </ol>
          </section>

          {(o.hris.offer || o.hris.employee) && (
            <section className="surface-card space-y-1 p-5 text-sm" aria-label="HRIS">
              <h2 className="text-base">In HRIS</h2>
              {o.hris.offer && <p>Offer: {o.hris.offer}</p>}
              {o.hris.signature_request && <p>Signature request: {o.hris.signature_request}</p>}
              {o.hris.onboarding && <p>Onboarding: {o.hris.onboarding}</p>}
              {o.hris.employee && <p>Employee: {o.hris.employee}</p>}
            </section>
          )}
        </aside>
      </div>

      {edit && (
        <OfferForm
          applicationId={o.application_id}
          offer={o}
          onClose={() => setEdit(false)}
          onSaved={() => {
            setEdit(false);
            void qc.invalidateQueries({ queryKey: ["offer", offerId] });
          }}
        />
      )}
      {ask === "approve" && (
        <Ask
          title="Approve this offer"
          text="After this, a recruiter can send it to the candidate."
          label="Approve"
          busy={act.isPending}
          onClose={() => setAsk(null)}
          onGo={(n) =>
            act.mutate({
              path: "decision",
              body: { decision: "approve", comment: n || undefined },
              ok: "Approved",
            })
          }
        />
      )}
      {ask === "reject" && (
        <Ask
          title="Send this offer back"
          text="The recruiter will see your reason and can change the offer."
          label="Send back"
          needText="Why?"
          danger
          busy={act.isPending}
          onClose={() => setAsk(null)}
          onGo={(n) =>
            act.mutate({
              path: "decision",
              body: { decision: "reject", comment: n },
              ok: "Sent back",
            })
          }
        />
      )}
      {ask === "send" && (
        <Ask
          title="Send this offer"
          text="The candidate gets the letter to sign in HRIS and is told in their portal. This is the last step before it is binding."
          label="Send now"
          busy={act.isPending}
          onClose={() => setAsk(null)}
          onGo={() => act.mutate({ path: "send", body: {}, ok: "Sent to the candidate" })}
        />
      )}
      {ask === "withdraw" && (
        <Ask
          title="Withdraw this offer"
          text="The signature request is cancelled in HRIS."
          label="Withdraw"
          needText="Why?"
          danger
          busy={act.isPending}
          onClose={() => setAsk(null)}
          onGo={(n) => act.mutate({ path: "withdraw", body: { reason: n }, ok: "Withdrawn" })}
        />
      )}
      {ask === "handoff" && (
        <Dialog open onOpenChange={(v) => !v && setAsk(null)}>
          <DialogContent>
            <DialogTitle>Start onboarding in HRIS</DialogTitle>
            <DialogDescription>
              HRIS sends the joining form and HR approves the new employee. Doing this twice
              never makes a second record.
            </DialogDescription>
            <label className="mt-3 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={hire} onChange={(e) => setHire(e.target.checked)} />{" "}
              Also mark this candidate as Hired
            </label>
            <label className="mt-2 flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={allowMissing}
                onChange={(e) => setAllowMissing(e.target.checked)}
              />{" "}
              Go on even if joining documents are still missing
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setAsk(null)}>
                Cancel
              </Button>
              <Button
                disabled={act.isPending}
                onClick={() =>
                  act.mutate({
                    path: "handoff",
                    body: { mark_hired: hire, allow_missing_documents: allowMissing },
                    ok: "Onboarding started",
                  })
                }
              >
                Start onboarding
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

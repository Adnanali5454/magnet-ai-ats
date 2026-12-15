/* eslint-disable @typescript-eslint/no-explicit-any */
import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { FileSignature } from "lucide-react";
import { useState } from "react";
import { Select, dateOnly } from "@/components/ats/ui";
import { OfferStatusBadge } from "@/components/offers/shared";
import { EmptyState } from "@/components/shell/EmptyState";
import { PageHeader } from "@/components/shell/PageHeader";
import { Skeleton } from "@/components/ui/skeleton";
import { app, qs } from "@/lib/app-api";
import { OFFER_STATUSES, OFFER_STATUS_LABELS } from "@/lib/offers";
import { can } from "@/lib/roles";
import { useSession } from "@/lib/session";

export const Route = createFileRoute("/_app/offers/")({ component: OffersPage });

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="surface-card p-4">
      <div className="text-2xl font-bold">{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
    </div>
  );
}

function OffersPage() {
  const { data: session } = useSession();
  const roles = session?.user.roles ?? [];
  const [status, setStatus] = useState("");
  const list = useQuery({
    queryKey: ["offers", "list", status],
    queryFn: () => app<{ offers: any[] }>(`/offers${qs({ status, limit: 100 })}`),
    enabled: can(roles, "offers.view"),
  });
  const stats = useQuery({
    queryKey: ["offers", "analytics"],
    queryFn: () => app<any>("/offers/analytics"),
    enabled: can(roles, "offers.view") && can(roles, "reports.view"),
  });
  if (session && !can(roles, "offers.view"))
    return (
      <EmptyState
        icon={FileSignature}
        title="Offers are not part of your role"
        description="Ask a Magnet Admin if you need to see them."
      />
    );
  const s = stats.data;
  return (
    <div>
      <PageHeader
        title="Offers"
        description="Draft, approve, send, sign and hand over. A person decides every step. Start a new offer from a candidate's page."
      />
      {s && (
        <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Offer numbers">
          <Stat label="Sent (last 180 days)" value={s.sent} />
          <Stat label="Signed" value={s.signed} />
          <Stat
            label="Acceptance rate"
            value={s.acceptance_rate == null ? "n/a" : `${s.acceptance_rate}%`}
          />
          <Stat label="Hours to sign" value={s.avg_hours_to_sign ?? "n/a"} />
        </div>
      )}
      <div className="mb-4 max-w-xs">
        <Select
          aria-label="Filter by status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">All offers</option>
          {OFFER_STATUSES.map((st) => (
            <option key={st} value={st}>
              {OFFER_STATUS_LABELS[st]}
            </option>
          ))}
        </Select>
      </div>
      {list.isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : (list.data?.offers ?? []).length === 0 ? (
        <EmptyState
          title="No offers yet"
          feature="offers"
          description="Open a candidate in the Offer stage and choose Make an offer."
          icon={FileSignature}
        />
      ) : (
        <div className="surface-card overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th className="p-3">Offer</th>
                <th className="p-3">Candidate</th>
                <th className="p-3">Job</th>
                <th className="p-3">Status</th>
                <th className="p-3">Joining</th>
              </tr>
            </thead>
            <tbody>
              {list.data!.offers.map((o) => (
                <tr key={o.id} className="border-t border-border">
                  <td className="p-3">
                    <Link
                      to="/offers/$offerId"
                      params={{ offerId: o.id }}
                      className="font-semibold underline"
                    >
                      {o.code}
                    </Link>
                  </td>
                  <td className="p-3">{o.candidate_name}</td>
                  <td className="p-3">{o.job_title}</td>
                  <td className="p-3">
                    <OfferStatusBadge status={o.status} />
                  </td>
                  <td className="p-3">{dateOnly(o.joining_date)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

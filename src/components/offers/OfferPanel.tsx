/* eslint-disable @typescript-eslint/no-explicit-any */
/** Candidate 360 panel: offers of the current application and a way to make one. Pay is never shown here. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { FileSignature } from "lucide-react";
import { useState } from "react";
import { dateOnly } from "@/components/ats/ui";
import { Button } from "@/components/ui/button";
import { app } from "@/lib/app-api";
import { OPEN_OFFER_STATUSES } from "@/lib/offers";
import { OfferForm } from "./OfferForm";
import { OfferStatusBadge } from "./shared";

export function OfferPanel({
  applicationId,
  canManage,
  jobDefaults,
}: {
  applicationId: string;
  canManage: boolean;
  jobDefaults?: { designation?: string; department?: string | null; location?: string | null };
}) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const res = useQuery({
    queryKey: ["offers", "application", applicationId],
    queryFn: () => app<{ offers: any[] }>(`/applications/${applicationId}/offers`),
  });
  if (res.isError) return null;
  const rows = res.data?.offers ?? [];
  const blocking = rows.some((o) => (OPEN_OFFER_STATUSES as readonly string[]).includes(o.status));
  return (
    <section className="surface-card space-y-3 p-5" aria-label="Offers">
      <h2 className="flex items-center gap-2 text-base">
        <FileSignature className="size-4 text-primary-text" aria-hidden="true" /> Offers
      </h2>
      {rows.length === 0 && <p className="text-sm text-muted-foreground">No offer yet.</p>}
      <ul className="space-y-2">
        {rows.map((o) => (
          <li key={o.id} className="flex flex-wrap items-center gap-2 text-sm">
            <Link
              to="/offers/$offerId"
              params={{ offerId: o.id }}
              className="font-semibold underline"
            >
              {o.code}
            </Link>
            <OfferStatusBadge status={o.status} />
            {o.joining_date && (
              <span className="text-xs text-muted-foreground">
                Joins {dateOnly(o.joining_date)}
              </span>
            )}
          </li>
        ))}
      </ul>
      {canManage && !blocking && (
        <Button size="sm" onClick={() => setOpen(true)}>
          Make an offer
        </Button>
      )}
      {open && (
        <OfferForm
          applicationId={applicationId}
          jobDefaults={jobDefaults}
          onClose={() => setOpen(false)}
          onSaved={(o) => {
            setOpen(false);
            void qc.invalidateQueries({ queryKey: ["offers"] });
            void nav({ to: "/offers/$offerId", params: { offerId: o.id } });
          }}
        />
      )}
    </section>
  );
}

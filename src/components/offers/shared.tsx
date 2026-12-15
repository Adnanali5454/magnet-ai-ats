import { Badge } from "@/components/ui/badge";
import { OFFER_STATUS_LABELS, type OfferStatus } from "@/lib/offers";

const VARIANT: Record<string, "default" | "muted" | "pole" | "success" | "warning"> = {
  draft: "muted",
  pending_approval: "warning",
  approved: "success",
  rejected: "pole",
  sent: "default",
  viewed: "default",
  signed: "success",
  declined: "pole",
  expired: "muted",
  withdrawn: "pole",
};

export function OfferStatusBadge({ status }: { status: string }) {
  return (
    <Badge variant={VARIANT[status] ?? "muted"}>
      {OFFER_STATUS_LABELS[status as OfferStatus] ?? status}
    </Badge>
  );
}

export const inr = (n: number | null | undefined, cur = "INR") =>
  n == null
    ? ""
    : new Intl.NumberFormat(cur === "INR" ? "en-IN" : "en-US", {
        style: "currency",
        currency: cur,
        maximumFractionDigits: 0,
      }).format(n);

export const EVENT_LABELS: Record<string, string> = {
  created: "Draft created",
  edited: "Edited",
  submitted: "Sent for approval",
  approval_requested: "Approvers told",
  approval_reminder: "Approvers reminded",
  step_approved: "Step approved",
  rejected: "Sent back",
  sent: "Sent to the candidate",
  viewed: "Opened by the candidate",
  signed: "Signed",
  declined: "Declined",
  expired: "Expired",
  withdrawn: "Withdrawn",
  candidate_accepted: "Candidate said yes in the portal",
  counter_received: "Candidate asked for a change",
  handoff: "Handed to HRIS",
  handoff_failed: "Hand-off failed",
  marked_hired: "Marked hired",
  auto_hired: "Marked hired by the owner's rule",
  auto_hire_failed: "Automatic hire did not work",
  "onboarding.approved": "HR approved the new joiner",
  "onboarding.rejected": "HR did not approve the new joiner",
  "employee.created": "Employee record created",
  signed_after_close: "Signed after the offer was closed: look at it",
};

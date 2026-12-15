/** Offers, verification and referrals: shared types and pure helpers. Browser safe, no server imports. Docs: docs/OFFERS.md. */

export const OFFER_STATUSES = [
  "draft",
  "pending_approval",
  "approved",
  "rejected",
  "sent",
  "viewed",
  "signed",
  "declined",
  "expired",
  "withdrawn",
] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];

export const OFFER_STATUS_LABELS: Record<OfferStatus, string> = {
  draft: "Draft",
  pending_approval: "Waiting for approval",
  approved: "Approved, ready to send",
  rejected: "Sent back",
  sent: "Sent to candidate",
  viewed: "Opened by candidate",
  signed: "Signed",
  declined: "Declined",
  expired: "Expired",
  withdrawn: "Withdrawn",
};

/** Offers that are still open on the candidate's side. */
export const LIVE_OFFER_STATUSES: readonly OfferStatus[] = ["sent", "viewed"];
/** Offers that block a new offer for the same application. */
export const OPEN_OFFER_STATUSES: readonly OfferStatus[] = [
  "draft",
  "pending_approval",
  "approved",
  "rejected",
  "sent",
  "viewed",
  "signed",
];

export const COMPONENT_KINDS = ["earning", "variable", "benefit"] as const;
export type ComponentKind = (typeof COMPONENT_KINDS)[number];

export interface CompComponent {
  name: string;
  kind: ComponentKind;
  /** per year, in the offer currency */
  annual: number;
}
export interface Compensation {
  currency: string;
  annual_ctc: number;
  components: CompComponent[];
  joining_bonus?: number;
  notes?: string;
}

export const round2 = (n: number) => Math.round(n * 100) / 100;

export function sumComponents(c: readonly CompComponent[]): number {
  return round2(c.reduce((s, x) => s + (Number.isFinite(x.annual) ? x.annual : 0), 0));
}

/** The components must add up to the annual CTC (a rupee of rounding is allowed). Returns a plain sentence or null. */
export function compProblem(c: Compensation): string | null {
  if (!(c.annual_ctc > 0)) return "Enter the annual CTC";
  if (!c.components.length) return "Add at least one component";
  const total = sumComponents(c.components);
  if (Math.abs(total - c.annual_ctc) > 1)
    return `The components add up to ${total} but the annual CTC is ${c.annual_ctc}. They must match.`;
  return null;
}

/** A starting split for the builder. Only a suggestion: HR can change every line. the HRIS's payroll structure stays the record. */
export function suggestedComponents(
  annualCtc: number,
  defaults: readonly {
    name: string;
    kind: ComponentKind;
    percent_of_ctc?: number;
  }[] = DEFAULT_COMPONENTS,
): CompComponent[] {
  const lines = defaults.map((d) => ({
    name: d.name,
    kind: d.kind,
    annual: round2(((d.percent_of_ctc ?? 0) / 100) * annualCtc),
  }));
  // put any rounding remainder on the first line so the total is exact
  const diff = round2(annualCtc - sumComponents(lines));
  if (lines.length && diff !== 0) lines[0].annual = round2(lines[0].annual + diff);
  return lines;
}

export const DEFAULT_COMPONENTS = [
  { name: "Basic", kind: "earning" as const, percent_of_ctc: 40 },
  { name: "House rent allowance", kind: "earning" as const, percent_of_ctc: 20 },
  { name: "Special allowance", kind: "earning" as const, percent_of_ctc: 30 },
  { name: "Provident fund (employer)", kind: "benefit" as const, percent_of_ctc: 5 },
  { name: "Performance bonus", kind: "variable" as const, percent_of_ctc: 5 },
];

export const DEFAULT_OFFER_CHAIN = [
  { key: "hr", label: "HR approval", role: "magnet_admin" },
] as const;

export const DEFAULT_LETTER = [
  "Dear {{candidate_name}},",
  "",
  "We are pleased to offer you the position of {{designation}} in {{department}} at {{company}}, based in {{location}}.",
  "",
  "Your annual cost to company will be {{currency}} {{annual_ctc}}, made up as follows:",
  "{{components_table}}",
  "",
  "Your joining date will be {{joining_date}}, with a probation period of {{probation_months}} months.",
  "This offer is valid until {{valid_until}}.",
  "",
  "Please sign the letter to accept. We look forward to working with you.",
  "",
  "{{company}} People team",
].join("\n");

export const MERGE_FIELDS = [
  "candidate_name",
  "designation",
  "department",
  "grade",
  "location",
  "company",
  "currency",
  "annual_ctc",
  "components_table",
  "joining_date",
  "probation_months",
  "valid_until",
  "reports_to",
] as const;

// ---- verification ---------------------------------------------------------------------------------------------------------------------

export const DOC_KINDS = [
  "id",
  "address",
  "education",
  "experience",
  "payslip",
  "pan",
  "other",
] as const;
export type DocKind = (typeof DOC_KINDS)[number];

export interface ChecklistItem {
  key: string;
  label: string;
  kind: DocKind;
  required: boolean;
  /** pre_offer documents gate the offer when the job asks for verification; pre_joining ones are collected after signing */
  stage: "pre_offer" | "pre_joining";
  accept: ("pdf" | "image")[];
  max_mb: number;
}

export const DEFAULT_CHECKLIST: ChecklistItem[] = [
  {
    key: "id_proof",
    label: "Photo ID (passport, driving licence or voter ID)",
    kind: "id",
    required: true,
    stage: "pre_offer",
    accept: ["pdf", "image"],
    max_mb: 5,
  },
  {
    key: "pan",
    label: "PAN card",
    kind: "pan",
    required: true,
    stage: "pre_offer",
    accept: ["pdf", "image"],
    max_mb: 5,
  },
  {
    key: "address_proof",
    label: "Address proof",
    kind: "address",
    required: true,
    stage: "pre_joining",
    accept: ["pdf", "image"],
    max_mb: 5,
  },
  {
    key: "degree",
    label: "Highest education certificate",
    kind: "education",
    required: true,
    stage: "pre_offer",
    accept: ["pdf", "image"],
    max_mb: 10,
  },
  {
    key: "experience_letter",
    label: "Experience or relieving letter (last employer)",
    kind: "experience",
    required: false,
    stage: "pre_joining",
    accept: ["pdf", "image"],
    max_mb: 10,
  },
  {
    key: "payslips",
    label: "Last 3 payslips",
    kind: "payslip",
    required: false,
    stage: "pre_joining",
    accept: ["pdf"],
    max_mb: 10,
  },
];

export const DOC_STATUS_LABELS: Record<string, string> = {
  requested: "Waiting for the candidate",
  uploaded: "Uploaded, to check",
  accepted: "Accepted",
  rejected: "Needs another file",
};

export const BG_STATUS_LABELS: Record<string, string> = {
  requested: "Requested",
  in_progress: "In progress",
  complete: "Complete",
  failed: "Failed",
  cancelled: "Cancelled",
};

// ---- candidate portal -----------------------------------------------------------------------------------------------------------------

/**
 * What a candidate sees for an application. Deliberately coarse: no scores, no stage names that reveal internal rules, no reasons.
 * `stageKind` is the kind of the stage the application sits in (applied | active | offer | hired).
 */
export function portalStatus(
  status: string,
  stageKind: string | null | undefined,
): { key: string; label: string } {
  if (status === "hired") return { key: "hired", label: "You are hired. Welcome." };
  if (status === "rejected") return { key: "closed", label: "We are not moving forward" };
  if (status === "withdrawn") return { key: "withdrawn", label: "You withdrew" };
  if (stageKind === "offer") return { key: "offer", label: "Offer stage" };
  if (stageKind === "hired") return { key: "hired", label: "You are hired. Welcome." };
  if (stageKind === "applied") return { key: "received", label: "Application received" };
  return { key: "in_review", label: "In review" };
}

export const REFERRAL_STATUS_LABELS: Record<string, string> = {
  received: "Received",
  in_review: "In review",
  offer: "Offer stage",
  hired: "Hired",
  closed: "Not moving forward",
  withdrawn: "Withdrew",
  duplicate: "Already known to us",
};

export const REFERRAL_CONSENT_VERSION = "referral-v1";
export const REFERRAL_CONSENT_TEXT =
  "I confirm this person knows I am sharing their name and contact details with the hiring team, and agrees to be contacted about this job. We keep their data as described in our candidate privacy notice (inactive data is anonymised after 5 years).";

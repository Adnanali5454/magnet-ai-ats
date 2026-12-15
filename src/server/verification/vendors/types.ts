/**
 * Background check vendor adapter (plan 7.17): one interface, vendors are added when the owner picks one. A vendor takes a candidate and a
 * package, later answers with a status and a short result per check, and may call a webhook. Raw reports never enter Magnet: only the coarse
 * result (clear | review | adverse) and a line per check. A result is never a verdict: a person reads it and records a decision.
 */
export type CheckStatus = "requested" | "in_progress" | "complete" | "failed" | "cancelled";
export type CheckResult = "clear" | "review" | "adverse";

export interface CheckLine {
  check: string;
  status: "clear" | "review" | "adverse" | "pending";
  note: string;
}
export interface VendorOrder {
  /** our reference, stable for one background check row */
  reference: string;
  package: string;
  candidate: { name: string; email: string | null };
}
export interface VendorStatus {
  status: CheckStatus;
  result?: CheckResult;
  lines?: CheckLine[];
  /** vendor event id, used to ignore a redelivered webhook */
  eventId?: string;
}

export interface BackgroundVendor {
  id: string;
  label: string;
  /** true when results are invented (sandbox); the UI says so and production refuses it unless allowed */
  sandbox: boolean;
  packages: { key: string; label: string; checks: string[] }[];
  order(o: VendorOrder): Promise<{ vendorRef: string; status: CheckStatus }>;
  status(vendorRef: string): Promise<VendorStatus>;
  cancel?(vendorRef: string): Promise<void>;
  /** vendors that call back: verify the request and return the status it carries. Unsigned or wrong requests return null. */
  parseWebhook?(
    rawBody: string,
    headers: Headers,
  ): { vendorRef: string; status: VendorStatus } | null;
}

const vendors = new Map<string, BackgroundVendor>();
export const registerBackgroundVendor = (v: BackgroundVendor) => vendors.set(v.id, v);
export const getBackgroundVendor = (id: string) => vendors.get(id);
export const allBackgroundVendors = () => [...vendors.values()];

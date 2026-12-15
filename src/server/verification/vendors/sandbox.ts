/**
 * Sandbox vendor: invented results from fixtures, no network. It lets recruiters, tests and demos walk the whole flow. The candidate's
 * e-mail tag picks the scenario: name+review@, name+adverse@, name+slow@, name+fail@ (anything else is clear).
 * Results here are NOT real checks and the UI says so. Production refuses this vendor unless BGV_ALLOW_SANDBOX=on.
 */
import { createHash } from "node:crypto";
import {
  registerBackgroundVendor,
  type BackgroundVendor,
  type CheckLine,
  type VendorStatus,
} from "./types";

export const SANDBOX_PACKAGES = [
  { key: "basic", label: "Basic (identity, address)", checks: ["Identity", "Address"] },
  {
    key: "standard",
    label: "Standard (identity, address, education, last employer)",
    checks: ["Identity", "Address", "Education", "Employment"],
  },
  {
    key: "full",
    label: "Full (standard plus criminal record and credit)",
    checks: ["Identity", "Address", "Education", "Employment", "Criminal record", "Credit"],
  },
];

type Scenario = "clear" | "review" | "adverse" | "slow" | "fail";
export const scenarioOf = (email: string | null): Scenario => {
  const tag = /\+([a-z]+)@/i.exec(email ?? "")?.[1]?.toLowerCase();
  return tag === "review" || tag === "adverse" || tag === "slow" || tag === "fail" ? tag : "clear";
};

const NOTES: Record<string, Record<string, string>> = {
  clear: {},
  review: {
    Employment: "Dates differ by two months from the application. Please read the note and decide.",
  },
  adverse: { Education: "The institution could not confirm this degree." },
};

export function linesFor(pkg: string, scenario: Scenario): CheckLine[] {
  const checks = SANDBOX_PACKAGES.find((p) => p.key === pkg)?.checks ?? SANDBOX_PACKAGES[1].checks;
  const kind = scenario === "review" || scenario === "adverse" ? scenario : "clear";
  return checks.map((c) => {
    const note = NOTES[kind][c];
    if (note) return { check: c, status: kind as "review" | "adverse", note };
    return { check: c, status: "clear" as const, note: "Matched" };
  });
}

/** How many status reads a "slow" order needs before it completes (deterministic for tests). */
export const SLOW_READS = 2;
const reads = new Map<string, number>();
const orders = new Map<string, { pkg: string; email: string | null; reference: string }>();

const refOf = (reference: string) =>
  `SBX-${createHash("sha256").update(reference).digest("hex").slice(0, 10).toUpperCase()}`;

export const sandboxVendor: BackgroundVendor = {
  id: "sandbox",
  label: "Sandbox vendor (invented results)",
  sandbox: true,
  packages: SANDBOX_PACKAGES,
  async order(o) {
    const vendorRef = refOf(o.reference);
    orders.set(vendorRef, { pkg: o.package, email: o.candidate.email, reference: o.reference });
    const sc = scenarioOf(o.candidate.email);
    if (sc === "fail")
      throw new Error("The sandbox vendor could not take this order (scenario: fail)");
    return { vendorRef, status: "in_progress" };
  },
  async status(vendorRef) {
    const o = orders.get(vendorRef);
    // a restart forgets the in-memory orders: answer as clear so a demo never hangs
    const sc = scenarioOf(o?.email ?? null);
    const n = (reads.get(vendorRef) ?? 0) + 1;
    reads.set(vendorRef, n);
    if (sc === "slow" && n <= SLOW_READS) return { status: "in_progress" } satisfies VendorStatus;
    const lines = linesFor(o?.pkg ?? "standard", sc === "slow" ? "clear" : sc);
    const result = lines.some((l) => l.status === "adverse")
      ? "adverse"
      : lines.some((l) => l.status === "review")
        ? "review"
        : "clear";
    return {
      status: "complete",
      result,
      lines,
      eventId: `${vendorRef}:complete`,
    } satisfies VendorStatus;
  },
  async cancel(vendorRef) {
    orders.delete(vendorRef);
  },
};
registerBackgroundVendor(sandboxVendor);
export const resetSandboxVendor = () => {
  reads.clear();
  orders.clear();
};

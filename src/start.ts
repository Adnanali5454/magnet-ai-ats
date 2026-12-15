import { createMiddleware, createStart } from "@tanstack/react-start";
import { runStartupChecks } from "./server/startup";
import { careersGate as gate } from "./server/careers/gate";

// Refuse to boot with an unsafe configuration (for example the dev login switched on in production).
// Server only: this file is also loaded in the browser bundle.
if (typeof window === "undefined") {
  try {
    runStartupChecks();
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}

// Careers site gate: 410 for closed jobs, 404 for unknown ones, and no staff pages on the careers host (src/server/careers/gate.ts).
const careersGate = createMiddleware({ type: "request" }).server(async ({ request, next }) => {
  const blocked = await gate(request);
  return blocked ?? next();
});

export const startInstance = createStart(() => ({ requestMiddleware: [careersGate] }));

/**
 * Verification connectors (plan 7.17).
 *  - bgv_sandbox: the sandbox background check vendor. Switch it on to walk the flow with invented results. A real vendor is added as another
 *    `bgv_<id>` connector plus an adapter in src/server/verification/vendors when the owner picks one.
 *  - digilocker: fetch issued documents with the candidate's consent. NOT BUILT: The company must first be onboarded as a requester on API Setu
 *    and the endpoints are unverified (docs/sources/digilocker.md). The connector exists so the Control Center shows the status and the flag.
 */
import { z } from "zod";
import { registerConnector } from "../registry";

registerConnector({
  id: "bgv_sandbox",
  name: "Background checks (sandbox vendor)",
  group: "Data",
  icon: "shield-check",
  availability: "live",
  description:
    "A practice vendor that returns invented results, so you can try ordering, reading and recording a decision. Not a real check. Switch it off when a real vendor is added.",
  endpointsVerified: true,
  auth: "none",
  configSchema: z.object({}),
  credentials: [],
  noCredentialsNeeded: true,
  async test() {
    return {
      ok: true,
      message: "The sandbox vendor is built in and answers without a network call.",
      account: "sandbox",
    };
  },
});

registerConnector({
  id: "digilocker",
  name: "DigiLocker (issued documents)",
  group: "Data",
  icon: "folder-lock",
  availability: "waiting",
  availabilityNote:
    "Waiting for the company to be onboarded as a requester on API Setu. The research note lists what is verified and what is not.",
  description:
    "Fetch government issued documents (for example Aadhaar, PAN, marksheets) straight from the candidate's DigiLocker, with their consent.",
  endpointsVerified: false,
  docsUrl: "https://partners.digitallocker.gov.in/",
  auth: "oauth2",
  configSchema: z.object({ clientId: z.string().trim().max(100).optional() }),
  configLabels: { clientId: { label: "Client id", help: "Given by API Setu after onboarding." } },
  credentials: [{ key: "client_secret", label: "Client secret", secret: true, required: true }],
  async test() {
    if (process.env.DIGILOCKER_ENABLED !== "on")
      return {
        ok: false,
        message:
          "Not built yet. Set DIGILOCKER_ENABLED=on only after onboarding and a code review (docs/sources/digilocker.md).",
      };
    return {
      ok: false,
      message: "The DigiLocker calls are not written yet. See docs/sources/digilocker.md.",
    };
  },
});
